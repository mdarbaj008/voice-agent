import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { ActiveSpeaker, AudioLevelsSnapshot, CallStatus } from "../hooks/useLiveCall";

interface AudioVisualizerProps {
  status: CallStatus;
  activeSpeaker: ActiveSpeaker;
  isMuted: boolean;
  audioLevelsRef: MutableRefObject<AudioLevelsSnapshot>;
}

const BAR_COUNT = 27;

export function AudioVisualizer({
  status,
  activeSpeaker,
  isMuted,
  audioLevelsRef,
}: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedBarsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let rafId = 0;

    const draw = (timeMs: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(200, Math.round(rect.width));
      const height = Math.max(96, Math.round(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const snapshot = audioLevelsRef.current;
      const isLive = status === "connected";
      const isConnecting = status === "connecting" || status === "requesting_mic";

      const barGap = width < 320 ? 5 : 7;
      const totalGap = barGap * (BAR_COUNT - 1);
      const barWidth = Math.max(3, Math.min(7, (width - 24 - totalGap) / BAR_COUNT));
      const totalWidth = barWidth * BAR_COUNT + totalGap;
      const startX = (width - totalWidth) / 2;
      const centerY = height / 2;
      const maxBarHeight = height - 20;

      const centerIndex = (BAR_COUNT - 1) / 2;
      const t = timeMs / 1000;

      // Determine active palette color
      let fillStyle = "#CBD5E1"; // slate-300 idle
      if (isConnecting) {
        fillStyle = "#64748B"; // slate-500
      } else if (isLive) {
        if (activeSpeaker === "assistant") {
          fillStyle = "#2563EB"; // blue-600
        } else if (activeSpeaker === "user" && !isMuted) {
          fillStyle = "#059669"; // emerald-600
        } else {
          fillStyle = "#94A3B8"; // slate-400 listening quiet
        }
      }

      ctx.fillStyle = fillStyle;

      for (let i = 0; i < BAR_COUNT; i++) {
        const distFromCenter = Math.abs(i - centerIndex) / centerIndex;
        const bellEnvelope = Math.cos(distFromCenter * (Math.PI / 2));
        let targetHeight = 6;

        if (isConnecting && !prefersReducedMotion) {
          const wave = (Math.sin(t * 4.2 - i * 0.42) + 1) / 2;
          targetHeight = 8 + wave * 18 * (0.4 + 0.6 * bellEnvelope);
        } else if (isLive) {
          const isAssistantActive = snapshot.assistantLevel > 0.03;
          const isUserActive = !isMuted && snapshot.userLevel > 0.04;

          if (isAssistantActive || isUserActive) {
            const freqArray = isAssistantActive
              ? snapshot.assistantFreqs
              : snapshot.userFreqs;
            const overallLevel = isAssistantActive
              ? snapshot.assistantLevel
              : snapshot.userLevel;

            const freqIdx = Math.min(
              freqArray.length - 1,
              Math.floor(Math.abs(i - centerIndex) * 1.4) + 1
            );
            const freqEnergy = (freqArray[freqIdx] || 0) / 255;
            const combined = Math.min(1, freqEnergy * 0.65 + overallLevel * 0.65);

            if (prefersReducedMotion) {
              targetHeight = 10 + combined * maxBarHeight * 0.7 * bellEnvelope;
            } else {
              const subtleRipple = 0.88 + 0.12 * Math.sin(t * 9 + i * 0.7);
              targetHeight =
                8 +
                combined *
                  maxBarHeight *
                  (0.35 + 0.65 * bellEnvelope) *
                  subtleRipple;
            }
          } else {
            // Calm idle listening baseline
            const gentleBreath = prefersReducedMotion
              ? 0.5
              : (Math.sin(t * 1.8 + i * 0.3) + 1) / 2;
            targetHeight = 6 + gentleBreath * 6 * bellEnvelope;
          }
        } else {
          // Idle or ended state — crisp resting baseline
          targetHeight = 6 + bellEnvelope * 6;
        }

        const current = smoothedBarsRef.current[i] || 6;
        const lerpFactor = targetHeight > current ? 0.34 : 0.16;
        const smoothed = current + (targetHeight - current) * lerpFactor;
        smoothedBarsRef.current[i] = smoothed;

        const barH = Math.max(5, Math.min(maxBarHeight, smoothed));
        const x = startX + i * (barWidth + barGap);
        const y = centerY - barH / 2;
        const radius = barWidth / 2;

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, radius);
        ctx.fill();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeSpeaker, audioLevelsRef, isMuted, status]);

  return (
    <div
      className="w-full flex items-center justify-center py-4"
      role="img"
      aria-label={
        status === "connected"
          ? activeSpeaker === "assistant"
            ? "Audio visualizer active: AI assistant is speaking"
            : activeSpeaker === "user"
              ? "Audio visualizer active: You are speaking"
              : "Audio visualizer active: Listening"
          : "Audio visualizer idle"
      }
    >
      <canvas
        ref={canvasRef}
        className="w-full max-w-[340px] h-[112px] block"
      />
    </div>
  );
}
