import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { getCreditBalance } from "@/lib/credits";
import { getOrCreateUserProfile } from "@/lib/db";
import { getConversionProviderConfig } from "@/lib/conversion-provider-config";
import { checkConversionLimit } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase";
import { conversionBatchCreateBodySchema } from "@/lib/validators";
import {
  BOOK_LOCKED_FOR_EDITING_ERROR,
  isBookLockedForEditing,
} from "@/lib/print-snapshot";

export async function POST(request: Request) {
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

  const parsed = conversionBatchCreateBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { storage_paths, conversion_context, book_id } = parsed.data;
  if (new Set(storage_paths).size !== storage_paths.length) {
    return NextResponse.json(
      { error: "Duplicate images are not allowed in the same batch." },
      { status: 400 },
    );
  }
  if (conversion_context === "book" && !book_id) {
    return NextResponse.json(
      { error: "book_id is required for book conversion batches." },
      { status: 400 },
    );
  }

  const providerConfig = getConversionProviderConfig();
  if (!providerConfig.ok) {
    return NextResponse.json(
      { error: providerConfig.error },
      { status: providerConfig.status },
    );
  }

  await getOrCreateUserProfile(userId);
  const balance = await getCreditBalance(userId);
  if (balance.total < storage_paths.length) {
    return NextResponse.json(
      {
        code: "INSUFFICIENT_CREDITS",
        message: `You need ${storage_paths.length} credits to convert these images. You have ${balance.total}.`,
      },
      { status: 402 },
    );
  }

  const supabase = createServerSupabaseClient();
  if (conversion_context === "book" && book_id) {
    const { data: book } = await supabase
      .from("books")
      .select("id, page_count, page_tier")
      .eq("id", book_id)
      .eq("user_id", userId)
      .single();
    if (!book) {
      return NextResponse.json({ error: "Book not found" }, { status: 404 });
    }
    if (await isBookLockedForEditing(supabase, book_id)) {
      return NextResponse.json(
        { error: BOOK_LOCKED_FOR_EDITING_ERROR },
        { status: 409 },
      );
    }
    const maxPages = book.page_tier ?? 128;
    const remaining = maxPages - (book.page_count ?? 0);
    if (storage_paths.length > remaining) {
      return NextResponse.json(
        {
          error: `This book has room for ${remaining} more image${remaining === 1 ? "" : "s"}. Select fewer images or remove pages first.`,
        },
        { status: 400 },
      );
    }
  }

  const convLimit = checkConversionLimit(userId, storage_paths.length);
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

  const { data: batch, error: batchError } = await supabase
    .from("conversion_batches")
    .insert({
      user_id: userId,
      conversion_context,
      book_id: book_id ?? null,
      status: "pending",
      total_count: storage_paths.length,
    })
    .select("id, status, total_count, completed_count, failed_count")
    .single();

  if (batchError || !batch) {
    console.error("conversion_batches insert", batchError);
    return NextResponse.json(
      { error: "Failed to create conversion batch" },
      { status: 500 },
    );
  }

  const { error: itemsError } = await supabase
    .from("conversion_batch_items")
    .insert(
      storage_paths.map((path, index) => ({
        batch_id: batch.id,
        user_id: userId,
        item_index: index,
        original_image_path: path,
        status: "pending",
      })),
    );

  if (itemsError) {
    console.error("conversion_batch_items insert", itemsError);
    await supabase.from("conversion_batches").delete().eq("id", batch.id);
    return NextResponse.json(
      { error: "Failed to create conversion batch items" },
      { status: 500 },
    );
  }

  return NextResponse.json({ batch });
}
