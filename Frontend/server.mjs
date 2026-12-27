import { createServer } from "node:http";
import next from "next";
import { GoogleGenAI, Modality, Type } from "@google/genai";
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

const LIVE_TOOL_DECLARATIONS = [
  {
    name: "find_nearby_doctors",
    description:
      "Search real active doctors in the Oxpecker PostgreSQL database based on the caller's symptoms/specialty and shared location (GPS or neighborhood). Ranks matches by nearby proximity, lower consultation fee, and strong rating. Returns LOCATION_REQUIRED if the caller has not shared their location yet.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        symptom: {
          type: Type.STRING,
          description: "Short summary of the caller's health complaint or symptoms (e.g., 'leg pain', 'fever', 'কোমর ব্যথা').",
        },
        speciality: {
          type: Type.STRING,
          description:
            "Suggested medical department if clear (e.g., Cardiology, Dermatology, ENT, Endocrinology, General Medicine, Gynaecology, Hepatology, Medicine, Nephrology, Neurology, Ophthalmology, Pediatric, Psychiatry, Surgery, Urology).",
        },
        areaText: {
          type: Type.STRING,
          description: "Neighborhood/area in Bangladesh if verbally mentioned by the caller (e.g., 'Dhanmondi', 'Mirpur', 'Uttara').",
        },
        maxFee: {
          type: Type.NUMBER,
          description: "Optional maximum consultation fee in BDT if the caller specified a budget.",
        },
        femaleOnly: {
          type: Type.BOOLEAN,
          description: "True if the caller asked specifically for a female doctor.",
        },
      },
    },
  },
  {
    name: "book_doctor_appointment",
    description:
      "Create a REAL doctor appointment in the Oxpecker PostgreSQL database ONLY AFTER the caller has explicitly agreed/confirmed to book a specific recommended doctor.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        doctorId: {
          type: Type.STRING,
          description: "Exact database id of the doctor returned by find_nearby_doctors.",
        },
        doctorName: {
          type: Type.STRING,
          description: "Exact doctor name as backup lookup if doctorId was omitted.",
        },
        preferredSlot: {
          type: Type.STRING,
          description: "Optional preferred time slot label from the doctor's availableSlots.",
        },
        confirmed: {
          type: Type.BOOLEAN,
          description: "Must be true ONLY when the caller explicitly confirmed they want to book this appointment.",
        },
        symptomSummary: {
          type: Type.STRING,
          description: "Brief symptom note attached to the database appointment.",
        },
      },
      required: ["confirmed"],
    },
  },
];

liveSockets.on("connection", async (client, request, url) => {
  const sessionId = url.searchParams.get("sessionId") || "";
  const origin = `http://127.0.0.1:${port}`;
  const cookieHeader = request.headers.cookie || "";
  let liveSession;
  let closed = false;
  const pendingAudio = [];

  const send = (message) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
  };

  const callLiveToolApi = async (action, args = {}) => {
    const res = await fetch(new URL("/api/ai/voice/live-tool", origin), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: cookieHeader,
      },
      body: JSON.stringify({ sessionId, action, args }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({ ok: false, error: "INVALID_JSON" }));
    return { statusCode: res.status, data };
  };

  const forwardAudio = async (raw, isBinary) => {
    if (isBinary) return send({ type: "error", code: "LIVE_JSON_REQUIRED" });
    try {
      const message = JSON.parse(raw.toString());
      if (message.type === "location") {
        const lat = typeof message.lat === "number" && Number.isFinite(message.lat) ? message.lat : null;
        const lng = typeof message.lng === "number" && Number.isFinite(message.lng) ? message.lng : null;
        const locationText = typeof message.label === "string" ? message.label.trim().slice(0, 80) : null;
        if (lat == null && lng == null && !locationText) return;
        const { data } = await callLiveToolApi("update_location", { lat, lng, locationText });
        if (data?.ok) {
          send({
            type: "location_updated",
            lat: data.userLat ?? lat,
            lng: data.userLng ?? lng,
            label: data.locationText ?? locationText ?? "GPS",
          });
          if (liveSession) {
            try {
              const areaHint = data.locationText ? ` (${data.locationText})` : "";
              liveSession.sendClientContent({
                turns: [
                  {
                    role: "user",
                    parts: [
                      {
                        text: `[Caller just shared their live GPS location${areaHint}. Acknowledge briefly if appropriate and call find_nearby_doctors now if they already asked for a doctor so you can recommend the nearest affordable doctor from the database.]`,
                      },
                    ],
                  },
                ],
                turnComplete: true,
              });
            } catch {}
          }
        }
        return;
      }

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
      headers: { cookie: cookieHeader },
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
        tools: [{ functionDeclarations: LIVE_TOOL_DECLARATIONS }],
        systemInstruction,
      },
      callbacks: {
        onopen: () => send({ type: "ready" }),
        onmessage: async (message) => {
          if (message.toolCall?.functionCalls?.length) {
            const functionResponses = [];
            for (const fnCall of message.toolCall.functionCalls) {
              const name = fnCall.name || "";
              const callId = fnCall.id || name;
              let payload;
              try {
                const { data } = await callLiveToolApi(name, fnCall.args || {});
                payload = data;
              } catch (err) {
                payload = {
                  ok: false,
                  status: "TOOL_ERROR",
                  message: err instanceof Error ? err.message : "Database lookup failed",
                };
              }
              if (payload?.status === "LOCATION_REQUIRED") {
                send({ type: "location_required" });
              } else if (payload?.status === "DOCTORS_FOUND" && Array.isArray(payload.doctors)) {
                send({ type: "doctor_options", doctors: payload.doctors });
              } else if ((payload?.status === "BOOKED" || payload?.status === "ALREADY_BOOKED") && payload.slip) {
                send({ type: "booking_complete", slip: payload.slip });
              }
              functionResponses.push({
                id: callId,
                name,
                response: payload,
              });
            }
            try {
              liveSession?.sendToolResponse({ functionResponses });
            } catch (err) {
              console.error(`[Oxpecker Voice] code=TOOL_RESPONSE_FAILED reason=${err instanceof Error ? err.message : err}`);
            }
          }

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
