import { createServer } from "node:http";
import next from "next";
import { GoogleGenAI, Modality } from "@google/genai";
import { WebSocketServer, WebSocket } from "ws";

const dev = process.argv.includes("--dev") || process.env.NODE_ENV === "development";
const hostname = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const app = next({ dev, hostname, port });
const handler = app.getRequestHandler();

await app.prepare();
const server = createServer((req, res) => handler(req, res));
const liveSockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  if (url.pathname !== "/live") return;
  liveSockets.handleUpgrade(request, socket, head, (ws) => liveSockets.emit("connection", ws, request, url));
});

liveSockets.on("connection", async (client, request, url) => {
  const sessionId = url.searchParams.get("sessionId") || "";
  const origin = `http://127.0.0.1:${port}`;
  let liveSession;
  let closed = false;
  const pendingAudio = [];

  const send = (message) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
  };

  const forwardAudio = (raw, isBinary) => {
    if (isBinary) return send({ type: "error", code: "LIVE_JSON_REQUIRED" });
    try {
      const message = JSON.parse(raw.toString());
      if (typeof message.audio !== "string" || message.audio.length > 220_000) {
        return send({ type: "error", code: "LIVE_AUDIO_INVALID" });
      }
      if (!liveSession) {
        if (pendingAudio.length >= 64) return send({ type: "error", code: "LIVE_AUDIO_BUFFER_FULL" });
        pendingAudio.push(message.audio);
        return;
      }
      liveSession.sendRealtimeInput({ audio: { data: message.audio, mimeType: "audio/pcm;rate=16000" } });
    } catch {
      send({ type: "error", code: "LIVE_MESSAGE_INVALID" });
    }
  };
  client.on("message", forwardAudio);

  try {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY_NOT_CONFIGURED");
    if (!sessionId) throw new Error("VOICE_SESSION_REQUIRED");

    // Reuse the app's session/auth checks and existing clinical system prompt.
    const configUrl = new URL(`/api/ai/voice/live-config?sessionId=${encodeURIComponent(sessionId)}`, origin);
    const configResponse = await fetch(configUrl, {
      headers: { cookie: request.headers.cookie || "" },
      signal: AbortSignal.timeout(5000),
    });
    if (!configResponse.ok) throw new Error(configResponse.status === 401 ? "UNAUTHORIZED" : "VOICE_SESSION_INVALID");
    const { systemInstruction } = await configResponse.json();

    // Live API is exposed on v1beta; the SDK's current default is v1.
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { apiVersion: "v1beta" },
    });
    liveSession = await ai.live.connect({
      model: "gemini-3.1-flash-live-preview",
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } } },
        systemInstruction,
      },
      callbacks: {
        onopen: () => send({ type: "ready" }),
        onmessage: (message) => {
          const content = message.serverContent;
          if (!content) return;
          const firstAudio = content.modelTurn?.parts?.[0]?.inlineData?.data;
          if (firstAudio) send({ type: "audio", audio: firstAudio });
          if (content.interrupted) send({ type: "interrupted" });
          if (content.turnComplete) send({ type: "turnComplete" });
          const inputText = content.inputTranscription?.text;
          if (inputText) send({ type: "transcription", role: "user", text: inputText });
          const outputText = content.outputTranscription?.text;
          if (outputText) send({ type: "transcription", role: "assistant", text: outputText });
        },
        onerror: (event) => {
          console.error("[Oxpecker Voice] code=GEMINI_LIVE_ERROR");
          send({ type: "error", code: "GEMINI_LIVE_ERROR" });
        },
        onclose: () => {
          if (!closed) send({ type: "closed" });
        },
      },
    });
    console.info(`[Oxpecker Voice] live_connected session=${sessionId} provider=gemini-live model=gemini-3.1-flash-live-preview voice=Aoede`);
    while (pendingAudio.length) {
      const audio = pendingAudio.shift();
      liveSession.sendRealtimeInput({ audio: { data: audio, mimeType: "audio/pcm;rate=16000" } });
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : "GEMINI_LIVE_CONNECT_FAILED";
    console.error(`[Oxpecker Voice] code=${code}`);
    send({ type: "error", code });
    closed = true;
    client.close(1011, "Live voice connection failed");
    try {
      liveSession?.close();
    } catch {}
  }

  client.on("close", () => {
    closed = true;
    try {
      liveSession?.close();
    } catch {}
  });
});

server.listen(port, hostname, () => console.info(`[Oxpecker] Next + Gemini Live listening on ${hostname}:${port}`));
