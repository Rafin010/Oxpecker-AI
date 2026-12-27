/**
 * Optional LLM enhancement for test classification (server-only).
 * Deterministic classification is always the source of truth; LLM output is
 * validated, sanitized and merged by sourceText, with graceful fallback.
 */
import { AzureOpenAIProvider } from "@/lib/ai/providers/azure";
import { OpenAIProvider } from "@/lib/ai/providers/openai";
import {
  buildClassificationPrompt,
  parseLlmClassification,
  type LlmTestHint,
} from "./classifier";

export function isLlmClassificationConfigured(): boolean {
  return Boolean(
    (process.env.AZURE_OPENAI_API_KEY || "").trim() || (process.env.OPENAI_API_KEY || "").trim()
  );
}

export async function requestLlmClassification(params: {
  patientAge?: number | null;
  patientSex?: string | null;
  chiefComplaint?: string | null;
  diagnosis?: string | null;
  ocrLines: string[];
}): Promise<{ items: LlmTestHint[]; provider: string } | null> {
  if (!params.ocrLines.length || !isLlmClassificationConfigured()) return null;
  const prompt = buildClassificationPrompt(params);
  const system =
    "You return strict JSON only: {\"tests\":[{nameEn,nameBn,reasonBn,priority,confidence,sourceText}]}. No markdown, no diagnosis, no treatment advice.";

  try {
    const openAiKey = (process.env.OPENAI_API_KEY || "").trim();
    const provider = openAiKey
      ? new OpenAIProvider({
          apiKey: openAiKey,
          model: process.env.OPENAI_MODEL || "gpt-4o-mini",
          temperature: 0.1,
          timeout: 9000,
          maxTokens: 2500,
        })
      : new AzureOpenAIProvider({
          apiKey: process.env.AZURE_OPENAI_API_KEY || "",
          endpoint: process.env.AZURE_OPENAI_ENDPOINT || "",
          deployment: process.env.AZURE_OPENAI_DEPLOYMENT || "gpt-5-mini",
          apiVersion: process.env.AZURE_OPENAI_API_VERSION || "2024-08-01-preview",
          temperature: 0.1,
          timeout: 9000,
          maxTokens: 2500,
        });

    const res = await provider.chat([
      { role: "system", content: system },
      { role: "user", content: prompt },
    ]);
    const items = parseLlmClassification(res.content || "");
    if (!items.length) return null;
    return { items, provider: res.provider || provider.name };
  } catch {
    return null;
  }
}
