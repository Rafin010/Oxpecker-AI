/**
 * Server-only vision OCR for টেস্ট যাচাই prescription images.
 *
 * Reuses the same Azure OpenAI / OpenAI provider configuration as the rest of
 * Oxpecker's vision pipeline, but gives reasoning deployments (gpt-5-mini) the
 * time and completion budget a full prescription transcription needs.
 * Callers fall back to the shared `callMultimodalVision` helper if this returns null.
 */

export interface PrescriptionOcrResult {
  rawText: string;
  isMedical: boolean;
  provider: string;
}

function looksNonMedical(text: string): boolean {
  const head = text.slice(0, 240);
  if (/^\s*IMAGE_CLASSIFICATION:\s*non[_-]?medical/i.test(text)) return true;
  if (/^\s*IMAGE_CLASSIFICATION:\s*medical/i.test(text)) return false;
  return /\bnon[_-]?medical\b/i.test(head) && text.trim().length < 400;
}

export async function ocrPrescriptionImageForTestJachai(
  buffer: Buffer,
  mimeType: string,
  systemPrompt: string
): Promise<PrescriptionOcrResult | null> {
  if (!buffer.length) return null;
  const cleanMime = mimeType || "image/jpeg";
  const dataUrl = `data:${cleanMime};base64,${buffer.toString("base64")}`;
  const userText =
    "Analyze this image according to the system instructions. Do not infer details that are not visible.";

  const azureKey = (process.env.AZURE_OPENAI_API_KEY || "").trim();
  const rawEndpoint = (process.env.AZURE_OPENAI_ENDPOINT || "").trim();
  if (azureKey && rawEndpoint) {
    try {
      let endpoint = rawEndpoint.replace(/\/+$/, "");
      if (!/^https?:\/\//i.test(endpoint)) endpoint = `https://${endpoint}`;
      const deployment = process.env.AZURE_OPENAI_DEPLOYMENT || "gpt-5-mini";
      const apiVersion = process.env.AZURE_OPENAI_API_VERSION || "2024-08-01-preview";
      const url = `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
      const payload: Record<string, unknown> = {
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
        max_completion_tokens: 4000,
      };
      if (/gpt-5|o1|o3|o4/i.test(deployment)) {
        payload.reasoning_effort = "low";
      } else {
        payload.temperature = 0.1;
      }
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-key": azureKey },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content === "string" && content.trim()) {
          return {
            rawText: content.trim(),
            isMedical: !looksNonMedical(content),
            provider: `Azure-OpenAI-${deployment}`,
          };
        }
      }
    } catch {
      // fall through to OpenAI direct / shared helper
    }
  }

  const openAiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (openAiKey) {
    try {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openAiKey}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-4o-mini",
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: [
                { type: "text", text: userText },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
          temperature: 0.1,
          max_tokens: 3500,
        }),
        signal: AbortSignal.timeout(40000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content === "string" && content.trim()) {
          return {
            rawText: content.trim(),
            isMedical: !looksNonMedical(content),
            provider: `OpenAI-${process.env.OPENAI_MODEL || "gpt-4o-mini"}`,
          };
        }
      }
    } catch {
      // fall through to shared helper
    }
  }

  return null;
}
