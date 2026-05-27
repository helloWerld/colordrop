import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { convertPageImage } from "@/lib/page-conversion";
import { createServerSupabaseClient } from "@/lib/supabase";
import type { ConversionContext } from "@/lib/validators";

type BatchRow = {
  id: string;
  conversion_context: ConversionContext;
  book_id: string | null;
  status: string;
  total_count: number;
};

type BatchItemRow = {
  id: string;
  original_image_path: string;
  item_index: number;
};

function truncateError(message: string): string {
  return message.length > 1000 ? `${message.slice(0, 1000)}...` : message;
}

async function refreshBatchStatus(
  supabase: SupabaseClient,
  batchId: string,
  totalCount: number,
) {
  const { data: rows } = await supabase
    .from("conversion_batch_items")
    .select("status")
    .eq("batch_id", batchId);

  const statuses = (rows ?? []).map((row) => String(row.status));
  const completed = statuses.filter((status) => status === "completed").length;
  const failed = statuses.filter((status) => status === "failed").length;
  const finished = completed + failed;
  const now = new Date().toISOString();
  const status =
    finished >= totalCount
      ? failed === 0
        ? "completed"
        : completed === 0
          ? "failed"
          : "partial"
      : "processing";

  const { data: batch } = await supabase
    .from("conversion_batches")
    .update({
      status,
      completed_count: completed,
      failed_count: failed,
      updated_at: now,
      completed_at: finished >= totalCount ? now : null,
    })
    .eq("id", batchId)
    .select(
      "id, conversion_context, book_id, status, total_count, completed_count, failed_count, created_at, updated_at, completed_at",
    )
    .single();

  return batch;
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ batchId: string }> },
) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { batchId } = await params;
  const supabase = createServerSupabaseClient();
  const { data: rawBatch, error: batchError } = await supabase
    .from("conversion_batches")
    .select("id, conversion_context, book_id, status, total_count")
    .eq("id", batchId)
    .eq("user_id", userId)
    .single();

  if (batchError || !rawBatch) {
    return NextResponse.json({ error: "Batch not found" }, { status: 404 });
  }

  const batch = rawBatch as BatchRow;
  if (["completed", "partial", "failed"].includes(batch.status)) {
    const refreshed = await refreshBatchStatus(supabase, batchId, batch.total_count);
    return NextResponse.json({ batch: refreshed, processed: false });
  }

  const { data: nextRaw } = await supabase
    .from("conversion_batch_items")
    .select("id, original_image_path, item_index")
    .eq("batch_id", batchId)
    .eq("user_id", userId)
    .eq("status", "pending")
    .order("item_index", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!nextRaw) {
    const refreshed = await refreshBatchStatus(supabase, batchId, batch.total_count);
    return NextResponse.json({ batch: refreshed, processed: false });
  }

  const next = nextRaw as BatchItemRow;
  const now = new Date().toISOString();
  const { data: claimedRaw, error: claimError } = await supabase
    .from("conversion_batch_items")
    .update({
      status: "processing",
      started_at: now,
      updated_at: now,
      error_message: null,
    })
    .eq("id", next.id)
    .eq("status", "pending")
    .select("id, original_image_path, item_index")
    .single();

  if (claimError || !claimedRaw) {
    const refreshed = await refreshBatchStatus(supabase, batchId, batch.total_count);
    return NextResponse.json({ batch: refreshed, processed: false });
  }

  await supabase
    .from("conversion_batches")
    .update({ status: "processing", updated_at: now })
    .eq("id", batchId);

  const claimed = claimedRaw as BatchItemRow;
  const result = await convertPageImage({
    supabase,
    userId,
    storagePath: claimed.original_image_path,
    conversionContext: batch.conversion_context,
    bookId: batch.book_id ?? undefined,
    addToBook: false,
  });

  const completedAt = new Date().toISOString();
  if (result.ok) {
    await supabase
      .from("conversion_batch_items")
      .update({
        status: "completed",
        saved_conversion_id: result.savedConversionId,
        outline_image_path: result.outlinePath,
        provider: result.provider,
        provider_cost_cents: result.providerCostCents,
        completed_at: completedAt,
        updated_at: completedAt,
      })
      .eq("id", claimed.id);
  } else {
    await supabase
      .from("conversion_batch_items")
      .update({
        status: "failed",
        error_message: truncateError(result.error),
        completed_at: completedAt,
        updated_at: completedAt,
      })
      .eq("id", claimed.id);
  }

  const refreshed = await refreshBatchStatus(supabase, batchId, batch.total_count);
  return NextResponse.json({
    batch: refreshed,
    processed: true,
    item_id: claimed.id,
    ok: result.ok,
  });
}
