import { useEffect, useRef, useState } from "react";
import { Check, Copy, Trash2 } from "lucide-react";
import type { CallStatus, TranscriptEntry } from "../hooks/useLiveCall";

interface LiveTranscriptProps {
  entries: TranscriptEntry[];
  status: CallStatus;
  onClear: () => void;
}

export function LiveTranscript({
  entries,
  status,
  onClear,
}: LiveTranscriptProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [entries]);

  const handleCopy = async () => {
    if (entries.length === 0) return;
    const formatted = entries
      .map(
        (entry) =>
          `[${entry.timestamp}] ${entry.role === "assistant" ? "AI Assistant" : "You"}: ${entry.text}`
      )
      .join("\n");

    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const isCallActive =
    status === "requesting_mic" ||
    status === "connecting" ||
    status === "connected";

  return (
    <section
      aria-label="Live Transcript"
      className="bg-white border border-slate-200/90 rounded-2xl flex flex-col min-h-[360px] lg:min-h-[540px] lg:max-h-[calc(100vh-11.5rem)]"
    >
      <div className="flex items-center justify-between gap-4 px-5 sm:px-6 py-4 border-b border-slate-100">
        <div className="flex items-baseline gap-2 min-w-0">
          <h2 className="text-base font-semibold text-slate-900 whitespace-nowrap">
            Live Transcript
          </h2>
          {entries.length > 0 && (
            <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">
              · {entries.length} {entries.length === 1 ? "message" : "messages"}
            </span>
          )}
        </div>

        {entries.length > 0 && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>

            {!isCallActive && (
              <button
                type="button"
                onClick={onClear}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div
        className="flex-1 overflow-y-auto px-5 sm:px-6 py-5"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {entries.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-md mx-auto py-8 text-left">
            <p className="text-sm font-medium text-slate-800 mb-2">
              {status === "connected"
                ? "Listening for the conversation..."
                : "Conversation words appear here in real time."}
            </p>
            <p className="text-sm text-slate-500 leading-relaxed mb-6">
              The assistant answers in Hindi, English, or Hinglish, keeps replies
              short, and stops speaking immediately whenever you interrupt.
            </p>

            <div className="border-t border-slate-100 pt-5 space-y-2.5 text-xs text-slate-500">
              <p className="font-medium text-slate-700">
                Information collected for the owner
              </p>
              <ul className="space-y-1.5 list-disc list-inside text-slate-500">
                <li>Caller&apos;s name</li>
                <li>Reason for calling</li>
                <li>Callback phone number (repeated to confirm)</li>
                <li>Urgency level</li>
              </ul>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {entries.map((entry) => {
              const isAssistant = entry.role === "assistant";
              return (
                <div
                  key={entry.id}
                  className={`flex flex-col ${isAssistant ? "items-start" : "items-end"}`}
                >
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 mb-1.5 px-1">
                    <span className="font-medium text-slate-700">
                      {isAssistant ? "AI Assistant" : "You"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{entry.timestamp}</span>
                    {entry.wasInterrupted && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-400">Interrupted</span>
                      </>
                    )}
                  </div>

                  <div
                    className={`max-w-[88%] sm:max-w-[82%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed ${
                      isAssistant
                        ? "bg-slate-50 border border-slate-200/80 text-slate-900 rounded-tl-md"
                        : "bg-emerald-50/80 border border-emerald-200/80 text-slate-900 rounded-tr-md"
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">
                      {entry.text}
                      {!entry.isFinal && (
                        <span
                          className="inline-block w-1.5 h-4 ml-1 align-middle bg-slate-400/70 rounded-xs"
                          aria-hidden="true"
                        />
                      )}
                    </p>
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>
    </section>
  );
}
