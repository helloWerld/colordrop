import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { deductCredit, refundCredit, type DeductResult } from "@/lib/credits";
import { getOrCreateUserProfile } from "@/lib/db";
import { logIntegrationEvent } from "@/lib/integration-events";
import { runLineartWithFallback, type ConversionProvider } from "@/lib/convert";
import { getConversionProviderConfig } from "@/lib/conversion-provider-config";
import {
  BOOK_LOCKED_FOR_EDITING_ERROR,
  isBookLockedForEditing,
} from "@/lib/print-snapshot";
import type { ConversionContext } from "@/lib/validators";

type ConvertPageImageSuccess = {
  ok: true;
  savedConversionId: string;
  outlineUrl: string | null;
  outlinePath: string;
  pageId: string | null;
  provider: ConversionProvider | null;
  providerCostCents: number | null;
};

type ConvertPageImageFailure = {
  ok: false;
  status: number;
  body: Record<string, unknown>;
  error: string;
};

export type ConvertPageImageResult =
  | ConvertPageImageSuccess
  | ConvertPageImageFailure;

function sanitizeForClient(msg: string): string {
  if (msg.length > 200) return "";
  if (/token|key|secret|password|auth/i.test(msg)) return "";
  return msg;
}

function conversionErrorResponse(errMsg: string): {
  status: number;
  body: { error: string };
} {
  const isNoProvider = errMsg.includes("No conversion provider");
  const isReplicateAuth =
    errMsg.includes("401") ||
    errMsg.includes("Unauthorized") ||
    errMsg.includes("Unauthenticated") ||
    errMsg.includes("valid authentication token");
  const userMsg = isNoProvider
    ? "Conversion not configured. Set GEMINI_API_KEY or REPLICATE_API_TOKEN in .env.local."
    : isReplicateAuth
      ? "Replicate API token is invalid or expired. Set REPLICATE_API_TOKEN in .env.local."
      : (() => {
          const hint =
            errMsg.includes("not set") ||
            errMsg.includes("REPLICATE") ||
            errMsg.includes("GEMINI")
              ? " Set GEMINI_API_KEY or REPLICATE_API_TOKEN in .env.local."
              : "";
          const safe = sanitizeForClient(errMsg);
          return safe
            ? `Conversion failed: ${safe}.${hint}`
            : `Conversion failed. Please try again.${hint}`;
        })();

  return {
    status: isNoProvider ? 503 : 502,
    body: { error: userMsg },
  };
}

async function rollbackSavedConversionAfterBookPageFailure(
  supabase: SupabaseClient,
  args: {
    userId: string;
    deductResult: DeductResult;
    savedConversionId: string;
    outlinePath: string;
  },
): Promise<void> {
  const { userId, deductResult, savedConversionId, outlinePath } = args;
  if (deductResult.ok) await refundCredit(userId, deductResult);
  await supabase.from("saved_conversions").delete().eq("id", savedConversionId);
  await supabase.storage.from("outlines").remove([outlinePath]);
}

export async function convertPageImage(args: {
  supabase: SupabaseClient;
  userId: string;
  storagePath: string;
  conversionContext: ConversionContext;
  bookId?: string;
  addToBook?: boolean;
}): Promise<ConvertPageImageResult> {
  const {
    supabase,
    userId,
    storagePath,
    conversionContext,
    bookId,
    addToBook = false,
  } = args;

  if (addToBook && conversionContext === "book" && bookId) {
    const { data: bookRow } = await supabase
      .from("books")
      .select("id, page_count, page_tier")
      .eq("id", bookId)
      .eq("user_id", userId)
      .single();
    if (bookRow && (await isBookLockedForEditing(supabase, bookId))) {
      return {
        ok: false,
        status: 409,
        body: { error: BOOK_LOCKED_FOR_EDITING_ERROR },
        error: BOOK_LOCKED_FOR_EDITING_ERROR,
      };
    }
    const maxPages = bookRow?.page_tier ?? 128;
    if (bookRow && (bookRow.page_count ?? 0) >= maxPages) {
      const error = `This book has a maximum of ${maxPages} pages (${maxPages} images). Remove a page to add another.`;
      return { ok: false, status: 400, body: { error }, error };
    }
  }

  const providerConfig = getConversionProviderConfig();
  if (!providerConfig.ok) {
    return {
      ok: false,
      status: providerConfig.status,
      body: { error: providerConfig.error },
      error: providerConfig.error,
    };
  }

  await getOrCreateUserProfile(userId);
  const deductResult = await deductCredit(userId);
  if (!deductResult.ok) {
    return {
      ok: false,
      status: 402,
      body: {
        code: "INSUFFICIENT_CREDITS",
        message: "No conversion credits left. Buy more credits.",
      },
      error: "No conversion credits left. Buy more credits.",
    };
  }

  const { data: signed } = await supabase.storage
    .from("originals")
    .createSignedUrl(storagePath, 3600);
  if (!signed?.signedUrl) {
    if (deductResult.ok) await refundCredit(userId, deductResult);
    return {
      ok: false,
      status: 400,
      body: { error: "Could not get image URL" },
      error: "Could not get image URL",
    };
  }

  let outlineImageUrl: string;
  let provider: ConversionProvider | null = null;
  let providerCostCents: number | null = null;
  try {
    const conversion = await runLineartWithFallback(signed.signedUrl);
    outlineImageUrl = conversion.imageUrl;
    provider = conversion.provider;
    providerCostCents = conversion.providerCostCents;
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    console.error("Conversion failed", errMsg, e);
    await logIntegrationEvent(
      {
        provider: "conversion",
        eventType: "conversion.failed",
        severity: "error",
        status: "failed",
        bookId: bookId ?? null,
        errorMessage: errMsg,
        payload: { conversion_context: conversionContext, userId, storage_path: storagePath },
      },
      supabase,
    );
    if (deductResult.ok) await refundCredit(userId, deductResult);
    const response = conversionErrorResponse(errMsg);
    return {
      ok: false,
      status: response.status,
      body: response.body,
      error: response.body.error,
    };
  }

  const outlinePath = `${userId}/${crypto.randomUUID()}.png`;
  const imageRes = await fetch(outlineImageUrl);
  if (!imageRes.ok) {
    console.error(
      "Failed to fetch conversion output",
      outlineImageUrl,
      imageRes.status,
      imageRes.statusText,
    );
    if (deductResult.ok) await refundCredit(userId, deductResult);
    const error = `Conversion service returned an invalid image (${imageRes.status}). Please try again or use a different photo.`;
    return { ok: false, status: 502, body: { error }, error };
  }
  const imageBuffer = Buffer.from(await imageRes.arrayBuffer());
  const contentType = (() => {
    const raw = imageRes.headers.get("content-type");
    if (!raw) return "image/png";
    const base = raw.split(";")[0].trim().toLowerCase();
    if (base === "image/png" || base === "image/jpeg" || base === "image/webp") {
      return base;
    }
    return "image/png";
  })();
  const { error: uploadError } = await supabase.storage
    .from("outlines")
    .upload(outlinePath, imageBuffer, { contentType, upsert: false });

  if (uploadError) {
    console.error("Outline upload error", uploadError);
    if (deductResult.ok) await refundCredit(userId, deductResult);
    return {
      ok: false,
      status: 500,
      body: { error: "Failed to save converted image" },
      error: "Failed to save converted image",
    };
  }

  const { data: savedConversion, error: insertError } = await supabase
    .from("saved_conversions")
    .insert({
      user_id: userId,
      original_image_path: storagePath,
      outline_image_path: outlinePath,
      conversion_context: conversionContext,
      provider,
      provider_cost_cents: providerCostCents,
    })
    .select("id")
    .single();

  if (insertError || !savedConversion) {
    console.error("saved_conversions insert", {
      code: insertError?.code,
      message: insertError?.message,
      details: insertError?.details,
    });
    if (deductResult.ok) await refundCredit(userId, deductResult);
    await supabase.storage.from("outlines").remove([outlinePath]);
    return {
      ok: false,
      status: 500,
      body: { error: "Failed to save conversion" },
      error: "Failed to save conversion",
    };
  }

  await logIntegrationEvent(
    {
      provider: "conversion",
      eventType: "conversion.completed",
      severity: "info",
      status: "completed",
      bookId: bookId ?? null,
      payload: {
        conversion_context: conversionContext,
        saved_conversion_id: savedConversion.id,
        provider,
        provider_cost_cents: providerCostCents,
        provider_cost_captured: typeof providerCostCents === "number",
      },
    },
    supabase,
  );

  let pageId: string | null = null;
  if (addToBook && conversionContext === "book" && bookId) {
    const { data: book } = await supabase
      .from("books")
      .select("id")
      .eq("id", bookId)
      .eq("user_id", userId)
      .single();
    if (!book) {
      console.error("book not found for book conversion", { bookId, userId });
      await logIntegrationEvent(
        {
          provider: "conversion",
          eventType: "conversion.book_page_failed",
          severity: "error",
          status: "failed",
          bookId,
          errorMessage: "Book not found or access denied after saved_conversions insert",
          payload: { saved_conversion_id: savedConversion.id },
        },
        supabase,
      );
      await rollbackSavedConversionAfterBookPageFailure(supabase, {
        userId,
        deductResult,
        savedConversionId: savedConversion.id,
        outlinePath,
      });
      const error =
        "Could not add this page to your book. Your conversion credit was refunded.";
      return { ok: false, status: 404, body: { error }, error };
    }

    const { count } = await supabase
      .from("pages")
      .select("id", { count: "exact", head: true })
      .eq("book_id", bookId);
    const position = (count ?? 0) + 1;
    const { data: page, error: pageError } = await supabase
      .from("pages")
      .insert({
        book_id: bookId,
        position,
        saved_conversion_id: savedConversion.id,
        original_image_path: storagePath,
        outline_image_path: outlinePath,
        conversion_status: "completed",
        credit_value_cents: null,
      })
      .select("id")
      .single();

    if (pageError || !page) {
      console.error("pages insert after conversion", {
        code: pageError?.code,
        message: pageError?.message,
        details: pageError?.details,
      });
      await logIntegrationEvent(
        {
          provider: "conversion",
          eventType: "conversion.book_page_failed",
          severity: "error",
          status: "failed",
          bookId,
          errorMessage: pageError?.message ?? "pages insert failed",
          payload: {
            saved_conversion_id: savedConversion.id,
            details: pageError?.details,
          },
        },
        supabase,
      );
      await rollbackSavedConversionAfterBookPageFailure(supabase, {
        userId,
        deductResult,
        savedConversionId: savedConversion.id,
        outlinePath,
      });
      const error =
        "Failed to add this page to your book. Your conversion credit was refunded. Please try again.";
      return { ok: false, status: 500, body: { error }, error };
    }

    pageId = page.id;
    await supabase
      .from("books")
      .update({
        page_count: position,
        updated_at: new Date().toISOString(),
      })
      .eq("id", bookId);
  }

  const { data: outlineSigned } = await supabase.storage
    .from("outlines")
    .createSignedUrl(outlinePath, 3600);

  return {
    ok: true,
    savedConversionId: savedConversion.id,
    outlineUrl: outlineSigned?.signedUrl ?? null,
    outlinePath,
    pageId,
    provider,
    providerCostCents,
  };
}
