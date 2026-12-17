import {
  AlertCircle,
  Info,
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RotateCcw,
} from "lucide-react";
import { AudioVisualizer } from "./components/AudioVisualizer";
import { LiveTranscript } from "./components/LiveTranscript";
import { useLiveCall } from "./hooks/useLiveCall";
import { formatDuration } from "./lib/pcmAudio";

export default function App() {
  const {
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
  } = useLiveCall();

  const isActive =
    status === "requesting_mic" ||
    status === "connecting" ||
    status === "connected";

  const statusHeadline = (() => {
    if (status === "requesting_mic") return "Requesting microphone access";
    if (status === "connecting") return "Connecting your call";
    if (status === "connected") {
      if (isMuted) return "Microphone muted";
      if (activeSpeaker === "assistant") return "AI Assistant is speaking";
      if (activeSpeaker === "user") return "Listening to you";
      return "Call connected — speak anytime";
    }
    if (status === "ended") return "Call ended";
    if (status === "error") return error?.title || "Unable to connect";
    return "Ready to take a message";
  })();

  const statusDetail = (() => {
    if (status === "requesting_mic") {
      return "Please allow microphone permission in your browser prompt.";
    }
    if (status === "connecting") {
      return "Setting up a real-time audio line...";
    }
    if (status === "connected") {
      if (isMuted) {
        return "Unmute your microphone when you are ready to reply.";
      }
      if (activeSpeaker === "assistant") {
        return "You can speak at any moment to interrupt.";
      }
      return "Speak naturally in Hindi, English, or Hinglish.";
    }
    if (status === "ended") {
      return "Start a new call whenever you want to leave another message.";
    }
    if (status === "error") {
      return "Check the details below and retry.";
    }
    return "Tap Start Call to speak with the owner's AI assistant.";
  })();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Compact single-row top bar */}
      <header className="bg-white border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            AI Call Assistant
          </h1>

          <div className="flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap shrink-0">
            {status === "connected" ? (
              <>
                <span className="font-medium text-emerald-700">On call</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-slate-700">
                  {formatDuration(durationSeconds)}
                </span>
              </>
            ) : (
              <span>Hindi · English · Hinglish</span>
            )}
          </div>
        </div>
      </header>

      {/* Main responsive container */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-8 flex flex-col gap-5 sm:gap-6">
        {/* Mandatory AI disclosure banner */}
        <div
          role="note"
          className="bg-blue-50/90 border border-blue-200/80 rounded-xl px-4 py-2.5 flex items-center gap-2.5 text-sm text-blue-950"
        >
          <Info className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
          <p className="font-medium leading-snug">
            You are talking to an AI assistant.
          </p>
        </div>

        {/* 2-column desktop workspace, single-column mobile stack */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-stretch flex-1">
          {/* Left column: Call stage, audio visualizer, errors, and primary call controls */}
          <section
            aria-label="Voice Call Controls"
            className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6"
          >
            {/* Top call info row */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Voice Line
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Answers on behalf of the owner
                </p>
              </div>
              {(status === "connected" || status === "ended") && durationSeconds > 0 && (
                <div className="text-right">
                  <p className="font-mono text-base font-medium tabular-nums text-slate-900">
                    {formatDuration(durationSeconds)}
                  </p>
                  <p className="text-xs text-slate-500">Duration</p>
                </div>
              )}
            </div>

            {/* Centerpiece audio visualizer + live status */}
            <div className="flex flex-col items-center text-center py-2 sm:py-4">
              <AudioVisualizer
                status={status}
                activeSpeaker={activeSpeaker}
                isMuted={isMuted}
                audioLevelsRef={audioLevelsRef}
              />

              <div className="mt-3 max-w-xs">
                <p className="text-lg font-semibold text-slate-900 tracking-tight">
                  {statusHeadline}
                </p>
                <p className="text-sm text-slate-500 mt-1 leading-relaxed">
                  {statusDetail}
                </p>
              </div>
            </div>

            {/* Friendly error alert with Retry guidance */}
            {status === "error" && error && (
              <div
                role="alert"
                className="bg-red-50/90 border border-red-200 rounded-xl p-4 flex items-start gap-3 text-left"
              >
                <AlertCircle
                  className="w-5 h-5 text-red-600 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-red-950">
                    {error.title}
                  </p>
                  <p className="text-sm text-red-800/90 mt-1 leading-relaxed">
                    {error.message}
                  </p>
                </div>
              </div>
            )}

            {/* Primary thumb-friendly call actions */}
            <div className="pt-2">
              {status === "error" ? (
                <button
                  type="button"
                  onClick={startCall}
                  className="w-full min-h-[56px] px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-base font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm transition-all cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  <RotateCcw className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              ) : !isActive ? (
                <button
                  type="button"
                  onClick={startCall}
                  className="w-full min-h-[56px] px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-base font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm transition-all cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                >
                  <Phone className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Start Call</span>
                </button>
              ) : (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={toggleMute}
                    disabled={status !== "connected"}
                    aria-pressed={isMuted}
                    className={`min-h-[56px] px-4 sm:px-5 py-3.5 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
                      isMuted
                        ? "bg-slate-900 border-slate-900 text-white hover:bg-slate-800"
                        : "bg-white border-slate-300 text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    {isMuted ? (
                      <>
                        <MicOff className="w-5 h-5 shrink-0" aria-hidden="true" />
                        <span>Unmute</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-5 h-5 shrink-0" aria-hidden="true" />
                        <span>Mute</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={endCall}
                    className="flex-1 min-h-[56px] px-6 py-3.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white text-base font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm transition-all cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                  >
                    {status === "connecting" || status === "requesting_mic" ? (
                      <Loader2
                        className="w-5 h-5 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <PhoneOff className="w-5 h-5 shrink-0" aria-hidden="true" />
                    )}
                    <span>End Call</span>
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Right column: Live Transcript */}
          <div className="lg:col-span-7 flex flex-col">
            <LiveTranscript
              entries={transcript}
              status={status}
              onClear={clearTranscript}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
