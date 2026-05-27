import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase";
import { checkConversionLimit } from "@/lib/rate-limit";
import { convertBodySchema } from "@/lib/validators";
import { convertPageImage } from "@/lib/page-conversion";

export async function POST(request: Request) {
  try {
    return await handleConvert(request);
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    console.error("[pages/convert] Unhandled error", errMsg, e);
    const safe =
      errMsg.length <= 200 && !/token|key|secret|password|auth/i.test(errMsg)
        ? errMsg
        : "";
    return NextResponse.json(
      {
        error: safe
          ? `Conversion failed: ${safe}`
          : "Conversion failed. Please try again.",
      },
      { status: 502 },
    );
  }
}

async function handleConvert(request: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = convertBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { storage_path, conversion_context, book_id } = parsed.data;

  const convLimit = checkConversionLimit(userId);
  if (!convLimit.ok) {
    return NextResponse.json(
      { error: "Too many conversions this hour. Please try again later." },
      {
        status: 429,
        headers: convLimit.retryAfter
          ? { "Retry-After": String(convLimit.retryAfter) }
          : {},
      },
    );
  }

  const supabase = createServerSupabaseClient();
  const result = await convertPageImage({
    supabase,
    userId,
    storagePath: storage_path,
    conversionContext: conversion_context,
    bookId: book_id,
    addToBook: conversion_context === "book" && Boolean(book_id),
  });

  if (!result.ok) {
    return NextResponse.json(result.body, { status: result.status });
  }
  return NextResponse.json({
    saved_conversion_id: result.savedConversionId,
    outline_url: result.outlineUrl,
    page_id: result.pageId ?? undefined,
  });
}
