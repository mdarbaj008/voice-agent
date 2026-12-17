import "dotenv/config";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { GoogleGenAI, Modality } from "@google/genai";
import type { LiveServerMessage, Session } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === "production";

const LIVE_MODEL = "gemini-4-live";

const SYSTEM_INSTRUCTION =
  "You are a voice assistant answering calls on behalf of the owner. You are an AI, not a human. Greet with: 'Namaste, main AI assistant bol rahi hoon. Owner abhi phone nahi utha sakte. Main aapka message le sakti hoon.' Reply in the same language as the caller (Hindi, English or Hinglish). Keep replies to 1-2 short sentences and ask one question at a time. Collect the caller's name, reason for calling, callback number (repeat it back to confirm), and urgency. Never share private details, never make promises or bookings, never invent information.";

// Dedicated v1beta Live API client at module scope
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

type ClientMessage =
  | { type: "audio"; data: string }
  | { type: "end" };

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, model: LIVE_MODEL });
  });

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const host = req.headers.host || `localhost:${PORT}`;
    const url = new URL(req.url || "/", `http://${host}`);

    if (url.pathname === "/api/live") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    }
  });

  wss.on("connection", (clientWs) => {
    if (!process.env.GEMINI_API_KEY) {
      sendJson(clientWs, {
        type: "error",
        code: "MISSING_API_KEY",
        message:
          "The voice service is not configured yet. Please check the API key in Settings > Secrets and retry.",
      });
      clientWs.close(1011, "Missing API key");
      return;
    }

    let isClosed = false;
    let activeSession: Session | null = null;

    const closeSession = () => {
      if (isClosed) return;
      isClosed = true;
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // Ignore errors when closing an already closed session
        }
        activeSession = null;
      }
    };

    const sessionPromise: Promise<Session | null> = liveAi.live
      .connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Kore",
              },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: SYSTEM_INSTRUCTION,
        },
        callbacks: {
          onopen: () => {
            if (!isClosed) {
              sendJson(clientWs, { type: "ready" });
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== WebSocket.OPEN) return;

            const content = message.serverContent;
            if (!content) return;

            if (content.interrupted) {
              sendJson(clientWs, { type: "interrupted" });
            }

            if (content.inputTranscription?.text) {
              sendJson(clientWs, {
                type: "inputTranscript",
                text: content.inputTranscription.text,
                finished: Boolean(content.inputTranscription.finished),
              });
            }

            if (content.outputTranscription?.text) {
              sendJson(clientWs, {
                type: "outputTranscript",
                text: content.outputTranscription.text,
                finished: Boolean(content.outputTranscription.finished),
              });
            }

            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendJson(clientWs, {
                  type: "audio",
                  data: part.inlineData.data,
                });
              }
            }

            if (content.turnComplete) {
              sendJson(clientWs, { type: "turnComplete" });
            }
          },
          onerror: (event) => {
            const rawMessage =
              event && typeof event === "object" && "message" in event && typeof event.message === "string"
                ? event.message
                : "Connection to the AI voice service encountered an error.";
            console.error("[Gemini Live error]", rawMessage);
            sendJson(clientWs, {
              type: "error",
              code: "LIVE_ERROR",
              message: rawMessage,
            });
            closeSession();
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1011, "Upstream error");
            }
          },
          onclose: (event) => {
            const reason =
              event && typeof event === "object" && "reason" in event && typeof event.reason === "string"
                ? event.reason
                : "";
            const code =
              event && typeof event === "object" && "code" in event && typeof event.code === "number"
                ? event.code
                : 1000;

            if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
              sendJson(clientWs, {
                type: "closed",
                code,
                reason,
              });
              clientWs.close(1000, "Session closed");
            }
            isClosed = true;
            activeSession = null;
          },
        },
      })
      .then((session) => {
        if (isClosed || clientWs.readyState !== WebSocket.OPEN) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return null;
        }
        activeSession = session;

        // Prompt the assistant to speak its opening greeting immediately on call connect
        try {
          session.sendClientContent({
            turns: [
              {
                role: "user",
                parts: [
                  {
                    text: "The call just connected. Please greet the caller right now with your exact greeting.",
                  },
                ],
              },
            ],
            turnComplete: true,
          });
        } catch (err) {
          console.error("[Gemini Live greeting trigger error]", err);
        }

        return session;
      })
      .catch((err: unknown) => {
        const message =
          err instanceof Error
            ? err.message
            : "Could not connect to the AI voice service.";
        console.error("[Gemini Live connect failed]", message);
        sendJson(clientWs, {
          type: "error",
          code: "CONNECT_FAILED",
          message,
        });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, "Connect failed");
        }
        isClosed = true;
        return null;
      });

    clientWs.on("message", (raw) => {
      if (isClosed) return;
      let parsed: ClientMessage;
      try {
        parsed = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (parsed.type === "end") {
        closeSession();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1000, "Call ended");
        }
        return;
      }

      if (parsed.type === "audio" && typeof parsed.data === "string" && parsed.data.length > 0) {
        void sessionPromise.then((session) => {
          if (!session || isClosed) return;
          try {
            session.sendRealtimeInput({
              audio: {
                data: parsed.data,
                mimeType: "audio/pcm;rate=16000",
              },
            });
          } catch (err) {
            console.error("[Gemini Live sendRealtimeInput error]", err);
          }
        });
      }
    });

    clientWs.on("close", () => {
      closeSession();
    });

    clientWs.on("error", () => {
      closeSession();
    });
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`AI Call Assistant server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
