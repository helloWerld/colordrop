/**
 * Image conversion model IDs from environment.
 *
 * ---------------------------------------------------------------------------
 * Google Gemini — env `GEMINI_IMAGE_CONVERSION_MODEL`
 *
 * Used with `generateContent` and `responseModalities: ["IMAGE"]` for native
 * image output. Confirm IDs and capabilities at:
 * - https://ai.google.dev/gemini-api/docs/models
 *
 * Known image-capable model IDs for this flow:
 * - gemini-2.5-flash-image
 * ---------------------------------------------------------------------------
 */
const GEMINI_IMAGE_CONVERSION_MODELS = new Set([
  "gemini-2.5-flash-image",
]);

const DEFAULT_GEMINI_IMAGE_CONVERSION_MODEL = "gemini-2.5-flash-image";

export function getGeminiImageConversionModel(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.GEMINI_IMAGE_CONVERSION_MODEL?.trim();
  if (!raw) return DEFAULT_GEMINI_IMAGE_CONVERSION_MODEL;
  if (GEMINI_IMAGE_CONVERSION_MODELS.has(raw)) return raw;
  console.warn(
    `[gemini] Unknown GEMINI_IMAGE_CONVERSION_MODEL ${JSON.stringify(raw)}; using ${DEFAULT_GEMINI_IMAGE_CONVERSION_MODEL}.`,
  );
  return DEFAULT_GEMINI_IMAGE_CONVERSION_MODEL;
}
