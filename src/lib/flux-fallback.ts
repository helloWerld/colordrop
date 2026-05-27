/**
 * FLUX.1 Kontext Pro fallback used when Gemini conversion fails.
 */

import { lineartPromptWithDimensions } from "@/lib/lineart-prompt";

const FLUX_KONTEXT_PRO_MODEL = "black-forest-labs/flux-kontext-pro";
const REPLICATE_MODEL_URL =
  "https://api.replicate.com/v1/models/black-forest-labs/flux-kontext-pro/predictions";

type ReplicatePrediction = {
  id?: string;
  status?: "starting" | "processing" | "succeeded" | "failed" | "canceled";
  output?: unknown;
  error?: unknown;
  metrics?: Record<string, unknown>;
  urls?: {
    get?: string;
  };
};

export type LineartSourceDimensions = {
  width: number;
  height: number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readProviderError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return `${response.status} ${response.statusText}`;
  try {
    const json = JSON.parse(text) as { error?: unknown; detail?: unknown };
    return String(json.error ?? json.detail ?? text);
  } catch {
    return text;
  }
}

function extractFirstOutputUrl(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const first = output.find((entry) => typeof entry === "string");
    return typeof first === "string" ? first : null;
  }
  if (output && typeof output === "object" && "url" in output) {
    const url = (output as { url?: unknown }).url;
    return typeof url === "string" ? url : null;
  }
  return null;
}

async function pollPrediction(
  apiToken: string,
  initial: ReplicatePrediction,
): Promise<ReplicatePrediction> {
  let prediction = initial;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (
      prediction.status === "succeeded" ||
      prediction.status === "failed" ||
      prediction.status === "canceled"
    ) {
      return prediction;
    }

    if (!prediction.urls?.get) return prediction;
    await sleep(2_000);
    const response = await fetch(prediction.urls.get, {
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`Replicate polling failed: ${await readProviderError(response)}`);
    }
    prediction = (await response.json()) as ReplicatePrediction;
  }
  return prediction;
}

export async function runLineartFluxFallback(
  sourceImageUrl: string,
  dimensions: LineartSourceDimensions,
): Promise<{
  imageUrl: string;
  providerCostCents: number | null;
  usageMetadata?: Record<string, unknown> | null;
}> {
  const apiToken = process.env.REPLICATE_API_TOKEN;
  if (!apiToken) throw new Error("REPLICATE_API_TOKEN is not set");

  const prompt =
    lineartPromptWithDimensions(dimensions.width, dimensions.height) +
    " Preserve the uploaded image composition exactly. White or transparent background only.";

  const response = await fetch(REPLICATE_MODEL_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Cancel-After": "90s",
      "Content-Type": "application/json",
      Prefer: "wait=60",
    },
    body: JSON.stringify({
      input: {
        prompt,
        input_image: sourceImageUrl,
        aspect_ratio: "match_input_image",
        output_format: "png",
        safety_tolerance: 2,
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`Replicate prediction failed: ${await readProviderError(response)}`);
  }

  const prediction = await pollPrediction(
    apiToken,
    (await response.json()) as ReplicatePrediction,
  );
  if (prediction.status !== "succeeded") {
    throw new Error(
      `Replicate prediction ${prediction.status ?? "did not finish"}: ${String(
        prediction.error ?? "No output returned",
      )}`,
    );
  }

  const outputUrl = extractFirstOutputUrl(prediction.output);
  if (!outputUrl) throw new Error("Replicate returned no image URL");

  return {
    imageUrl: outputUrl,
    providerCostCents: null,
    usageMetadata: {
      provider: "replicate",
      model: FLUX_KONTEXT_PRO_MODEL,
      predictionId: prediction.id ?? null,
      metrics: prediction.metrics ?? null,
    },
  };
}
