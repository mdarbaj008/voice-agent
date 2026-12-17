import { useCallback, useEffect, useRef, useState } from "react";
import {
  computeRmsLevel,
  downsampleFloat32,
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
} from "../lib/pcmAudio";

export type CallStatus =
  | "idle"
  | "requesting_mic"
  | "connecting"
  | "connected"
  | "ended"
  | "error";

export type ActiveSpeaker = "none" | "user" | "assistant";

export interface CallError {
  kind: "mic_denied" | "mic_not_found" | "connection_dropped" | "service_error";
  title: string;
  message: string;
}

export interface TranscriptEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string;
  isFinal: boolean;
  wasInterrupted?: boolean;
}

export interface AudioLevelsSnapshot {
  userLevel: number;
  assistantLevel: number;
  userFreqs: Uint8Array<ArrayBuffer>;
  assistantFreqs: Uint8Array<ArrayBuffer>;
}

interface ServerLiveEvent {
  type:
    | "ready"
    | "audio"
    | "inputTranscript"
    | "outputTranscript"
    | "interrupted"
    | "turnComplete"
    | "error"
    | "closed";
  data?: string;
  text?: string;
  finished?: boolean;
  code?: string | number;
  message?: string;
  reason?: string;
}

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

function formatNowTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function appendTranscriptChunk(existing: string, incoming: string): string {
  if (!existing) return incoming.trimStart();
  if (!incoming) return existing;

  // Avoid inserting extra spaces before punctuation or when whitespace already borders the join
  const needsSpace =
    !/\s$/.test(existing) &&
    !/^\s/.test(incoming) &&
    !/^[.,!?;:।'"’)\]]/.test(incoming);

  return needsSpace ? `${existing} ${incoming}` : `${existing}${incoming}`;
}

export function useLiveCall() {
  const [status, setStatus] = useState<CallStatus>("idle");
  const [error, setError] = useState<CallError | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [activeSpeaker, setActiveSpeaker] = useState<ActiveSpeaker>("none");
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);

  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);

  const isMutedRef = useRef<boolean>(false);
  const isReadyRef = useRef<boolean>(false);
  const intentionalEndRef = useRef<boolean>(false);
  const callSessionIdRef = useRef<number>(0);
  const durationIntervalRef = useRef<number | null>(null);
  const speakerRafRef = useRef<number | null>(null);
  const lastUserVoiceTimeRef = useRef<number>(0);
  const activeSpeakerRef = useRef<ActiveSpeaker>("none");

  const audioLevelsRef = useRef<AudioLevelsSnapshot>({
    userLevel: 0,
    assistantLevel: 0,
    userFreqs: new Uint8Array(32),
    assistantFreqs: new Uint8Array(32),
  });

  const stopAllPlayback = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore nodes that have already stopped
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }, []);

  const cleanupResources = useCallback(() => {
    isReadyRef.current = false;

    if (durationIntervalRef.current !== null) {
      window.clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }

    if (speakerRafRef.current !== null) {
      window.cancelAnimationFrame(speakerRafRef.current);
      speakerRafRef.current = null;
    }

    stopAllPlayback();

    if (processorRef.current) {
      try {
        processorRef.current.onaudioprocess = null;
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (inputSourceRef.current) {
      try {
        inputSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      inputSourceRef.current = null;
    }

    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;
    outputGainRef.current = null;

    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }

    if (inputAudioCtxRef.current) {
      void inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    if (outputAudioCtxRef.current) {
      void outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1000, "Call ended");
        } catch {
          // ignore
        }
      }
    }

    audioLevelsRef.current.userLevel = 0;
    audioLevelsRef.current.assistantLevel = 0;
    audioLevelsRef.current.userFreqs.fill(0);
    audioLevelsRef.current.assistantFreqs.fill(0);
    activeSpeakerRef.current = "none";
    setActiveSpeaker("none");
  }, [stopAllPlayback]);

  const scheduleAudioChunk = useCallback((base64Pcm: string) => {
    const ctx = outputAudioCtxRef.current;
    const targetNode = outputGainRef.current;
    if (!ctx || !targetNode) return;

    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    const samples = pcm16Base64ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    // Explicit 24kHz buffer sampleRate guarantees correct pitch even if hardware runs at 48kHz
    const audioBuffer = ctx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
    audioBuffer.copyToChannel(samples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(targetNode);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, nextStartTimeRef.current);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      try {
        source.disconnect();
      } catch {
        // ignore
      }
      if (activeSourcesRef.current.size === 0 && outputAudioCtxRef.current) {
        if (outputAudioCtxRef.current.currentTime >= nextStartTimeRef.current - 0.05) {
          nextStartTimeRef.current = 0;
        }
      }
    };

    source.start(startAt);
  }, []);

  const handleTranscriptUpdate = useCallback(
    (role: "user" | "assistant", text: string, finished: boolean) => {
      const cleaned = text;
      if (!cleaned.trim() && !finished) return;

      setTranscript((prev) => {
        const next = [...prev];
        const otherRole = role === "user" ? "assistant" : "user";

        // Finalize any open entry from the other speaker
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].role === otherRole && !next[i].isFinal) {
            next[i] = { ...next[i], isFinal: true };
            break;
          }
        }

        const last = next[next.length - 1];
        if (last && last.role === role && !last.isFinal) {
          next[next.length - 1] = {
            ...last,
            text: appendTranscriptChunk(last.text, cleaned),
            isFinal: finished,
          };
          return next;
        }

        if (!cleaned.trim()) return next;

        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          role,
          text: cleaned.trimStart(),
          timestamp: formatNowTime(),
          isFinal: finished,
        });
        return next;
      });
    },
    []
  );

  const finalizeAssistantTurn = useCallback((wasInterrupted: boolean) => {
    setTranscript((prev) => {
      if (prev.length === 0) return prev;
      const lastIndex = prev.length - 1;
      const last = prev[lastIndex];
      if (last.role === "assistant" && !last.isFinal) {
        const next = [...prev];
        next[lastIndex] = {
          ...last,
          isFinal: true,
          wasInterrupted: wasInterrupted || last.wasInterrupted,
        };
        return next;
      }
      return prev;
    });
  }, []);

  const startAudioMeterLoop = useCallback((sessionId: number) => {
    const outputTimeData = new Uint8Array(64);

    const tick = () => {
      if (callSessionIdRef.current !== sessionId) return;

      const snapshot = audioLevelsRef.current;

      if (inputAnalyserRef.current && !isMutedRef.current) {
        inputAnalyserRef.current.getByteFrequencyData(snapshot.userFreqs);
      } else {
        snapshot.userFreqs.fill(0);
        snapshot.userLevel = 0;
      }

      if (outputAnalyserRef.current && activeSourcesRef.current.size > 0) {
        outputAnalyserRef.current.getByteFrequencyData(snapshot.assistantFreqs);
        outputAnalyserRef.current.getByteTimeDomainData(outputTimeData);
        let sumSq = 0;
        for (let i = 0; i < outputTimeData.length; i++) {
          const centered = (outputTimeData[i] - 128) / 128;
          sumSq += centered * centered;
        }
        snapshot.assistantLevel = Math.min(1, Math.sqrt(sumSq / outputTimeData.length) * 4.2);
      } else {
        snapshot.assistantFreqs.fill(0);
        snapshot.assistantLevel = 0;
      }

      const isAssistantPlaying = activeSourcesRef.current.size > 0;
      const isUserRecentlySpeaking =
        !isMutedRef.current && performance.now() - lastUserVoiceTimeRef.current < 320;

      const nextSpeaker: ActiveSpeaker = isAssistantPlaying
        ? "assistant"
        : isUserRecentlySpeaking
          ? "user"
          : "none";

      if (nextSpeaker !== activeSpeakerRef.current) {
        activeSpeakerRef.current = nextSpeaker;
        setActiveSpeaker(nextSpeaker);
      }

      speakerRafRef.current = window.requestAnimationFrame(tick);
    };

    speakerRafRef.current = window.requestAnimationFrame(tick);
  }, []);

  const startCall = useCallback(async () => {
    cleanupResources();
    const sessionId = ++callSessionIdRef.current;
    intentionalEndRef.current = false;
    isMutedRef.current = false;
    setIsMuted(false);
    setError(null);
    setDurationSeconds(0);
    setTranscript([]);
    setStatus("requesting_mic");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError({
        kind: "mic_not_found",
        title: "Microphone not supported",
        message:
          "Your browser does not support microphone access here. Try opening this app in a modern browser like Chrome or Safari.",
      });
      setStatus("error");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
          sampleRate: INPUT_SAMPLE_RATE,
        },
      });
    } catch (err: unknown) {
      if (callSessionIdRef.current !== sessionId) return;

      const domErr = err as { name?: string };
      if (
        domErr?.name === "NotAllowedError" ||
        domErr?.name === "PermissionDeniedError" ||
        domErr?.name === "SecurityError"
      ) {
        setError({
          kind: "mic_denied",
          title: "Microphone access was blocked",
          message:
            "Please allow microphone permission in your browser settings so the AI assistant can hear you, then tap Retry.",
        });
      } else if (
        domErr?.name === "NotFoundError" ||
        domErr?.name === "DevicesNotFoundError"
      ) {
        setError({
          kind: "mic_not_found",
          title: "No microphone found",
          message:
            "We couldn't detect a working microphone on this device. Connect a mic or headset and try again.",
        });
      } else {
        setError({
          kind: "mic_denied",
          title: "Could not start your microphone",
          message:
            "Something prevented access to your microphone. Check that no other app is locking it and tap Retry.",
        });
      }
      setStatus("error");
      return;
    }

    if (callSessionIdRef.current !== sessionId) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    mediaStreamRef.current = stream;
    setStatus("connecting");

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      const inputCtx = new AudioCtx({ sampleRate: INPUT_SAMPLE_RATE });
      const outputCtx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
      inputAudioCtxRef.current = inputCtx;
      outputAudioCtxRef.current = outputCtx;

      await Promise.all([
        inputCtx.state === "suspended" ? inputCtx.resume() : Promise.resolve(),
        outputCtx.state === "suspended" ? outputCtx.resume() : Promise.resolve(),
      ]);

      // Set up output playback chain with analyser
      const outputGain = outputCtx.createGain();
      outputGain.gain.value = 1;
      const outputAnalyser = outputCtx.createAnalyser();
      outputAnalyser.fftSize = 64;
      outputAnalyser.smoothingTimeConstant = 0.65;
      outputGain.connect(outputAnalyser);
      outputAnalyser.connect(outputCtx.destination);
      outputGainRef.current = outputGain;
      outputAnalyserRef.current = outputAnalyser;

      // Set up microphone capture chain with analyser + silent sink
      const micSource = inputCtx.createMediaStreamSource(stream);
      const inputAnalyser = inputCtx.createAnalyser();
      inputAnalyser.fftSize = 64;
      inputAnalyser.smoothingTimeConstant = 0.65;

      const processor = inputCtx.createScriptProcessor(2048, 1, 1);
      const silentGain = inputCtx.createGain();
      silentGain.gain.value = 0;

      micSource.connect(inputAnalyser);
      inputAnalyser.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputCtx.destination);

      inputSourceRef.current = micSource;
      inputAnalyserRef.current = inputAnalyser;
      processorRef.current = processor;

      const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${wsProtocol}//${window.location.host}/api/live`);
      wsRef.current = ws;

      processor.onaudioprocess = (audioEvent) => {
        if (callSessionIdRef.current !== sessionId) return;
        if (isMutedRef.current) {
          audioLevelsRef.current.userLevel = 0;
          return;
        }

        const rawSamples = audioEvent.inputBuffer.getChannelData(0);
        const rms = computeRmsLevel(rawSamples);
        audioLevelsRef.current.userLevel = rms;
        if (rms > 0.08) {
          lastUserVoiceTimeRef.current = performance.now();
        }

        if (!isReadyRef.current || ws.readyState !== WebSocket.OPEN) return;

        const pcm16k = downsampleFloat32(
          rawSamples,
          inputCtx.sampleRate,
          INPUT_SAMPLE_RATE
        );
        const base64 = float32ToPcm16Base64(pcm16k);
        ws.send(JSON.stringify({ type: "audio", data: base64 }));
      };

      ws.onmessage = (event) => {
        if (callSessionIdRef.current !== sessionId) return;

        let msg: ServerLiveEvent;
        try {
          msg = JSON.parse(String(event.data)) as ServerLiveEvent;
        } catch {
          return;
        }

        if (msg.type === "ready") {
          isReadyRef.current = true;
          setStatus("connected");
          startAudioMeterLoop(sessionId);
          durationIntervalRef.current = window.setInterval(() => {
            setDurationSeconds((prev) => prev + 1);
          }, 1000);
          return;
        }

        if (msg.type === "audio" && msg.data) {
          scheduleAudioChunk(msg.data);
          return;
        }

        if (msg.type === "interrupted") {
          stopAllPlayback();
          finalizeAssistantTurn(true);
          return;
        }

        if (msg.type === "inputTranscript" && typeof msg.text === "string") {
          handleTranscriptUpdate("user", msg.text, Boolean(msg.finished));
          return;
        }

        if (msg.type === "outputTranscript" && typeof msg.text === "string") {
          handleTranscriptUpdate("assistant", msg.text, Boolean(msg.finished));
          return;
        }

        if (msg.type === "turnComplete") {
          finalizeAssistantTurn(false);
          return;
        }

        if (msg.type === "error") {
          intentionalEndRef.current = true;
          cleanupResources();
          setError({
            kind: "service_error",
            title: "Call could not continue",
            message:
              msg.message ||
              "The AI voice service ran into a problem. Please tap Retry to reconnect.",
          });
          setStatus("error");
          return;
        }

        if (msg.type === "closed" && !intentionalEndRef.current) {
          cleanupResources();
          setError({
            kind: "connection_dropped",
            title: "Connection lost",
            message:
              "The voice connection closed unexpectedly. Tap Retry to start a fresh call.",
          });
          setStatus("error");
        }
      };

      ws.onerror = () => {
        if (callSessionIdRef.current !== sessionId || intentionalEndRef.current) return;
        cleanupResources();
        setError({
          kind: "connection_dropped",
          title: "Connection interrupted",
          message:
            "We lost the connection to the AI assistant. Check your internet connection and tap Retry.",
        });
        setStatus("error");
      };

      ws.onclose = () => {
        if (callSessionIdRef.current !== sessionId || intentionalEndRef.current) return;
        cleanupResources();
        setError({
          kind: "connection_dropped",
          title: "Call disconnected",
          message:
            "The connection dropped unexpectedly. Tap Retry to reconnect right away.",
        });
        setStatus("error");
      };
    } catch {
      if (callSessionIdRef.current !== sessionId) return;
      cleanupResources();
      setError({
        kind: "connection_dropped",
        title: "Could not initialize audio",
        message:
          "We couldn't start your browser's audio engine for the call. Please tap Retry.",
      });
      setStatus("error");
    }
  }, [
    cleanupResources,
    finalizeAssistantTurn,
    handleTranscriptUpdate,
    scheduleAudioChunk,
    startAudioMeterLoop,
    stopAllPlayback,
  ]);

  const endCall = useCallback(() => {
    intentionalEndRef.current = true;
    callSessionIdRef.current += 1;

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: "end" }));
      } catch {
        // ignore
      }
    }

    cleanupResources();
    setTranscript((prev) => prev.map((entry) => ({ ...entry, isFinal: true })));
    setStatus("ended");
  }, [cleanupResources]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      return next;
    });
  }, []);

  const clearTranscript = useCallback(() => {
    setTranscript([]);
  }, []);

  useEffect(() => {
    return () => {
      intentionalEndRef.current = true;
      callSessionIdRef.current += 1;
      cleanupResources();
    };
  }, [cleanupResources]);

  return {
    status,
    error,
    isMuted,
    activeSpeaker,
    durationSeconds,
    transcript,
    audioLevelsRef,
    startCall,
    endCall,
    toggleMute,
    clearTranscript,
  };
}
