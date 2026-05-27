import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase";

type BatchItemRow = {
  id: string;
  item_index: number;
  original_image_path: string;
  saved_conversion_id: string | null;
  outline_image_path: string | null;
  status: string;
  error_message: string | null;
  provider: string | null;
  provider_cost_cents: number | null;
  created_at: string;
  updated_at: string;
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ batchId: string }> },
) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { batchId } = await params;
  const supabase = createServerSupabaseClient();
  const { data: batch, error: batchError } = await supabase
    .from("conversion_batches")
    .select(
      "id, conversion_context, book_id, status, total_count, completed_count, failed_count, created_at, updated_at, completed_at",
    )
    .eq("id", batchId)
    .eq("user_id", userId)
    .single();

  if (batchError || !batch) {
    return NextResponse.json({ error: "Batch not found" }, { status: 404 });
  }

  const { data: itemRows, error: itemsError } = await supabase
    .from("conversion_batch_items")
    .select(
      "id, item_index, original_image_path, saved_conversion_id, outline_image_path, status, error_message, provider, provider_cost_cents, created_at, updated_at",
    )
    .eq("batch_id", batchId)
    .eq("user_id", userId)
    .order("item_index", { ascending: true });

  if (itemsError) {
    console.error("conversion_batch_items status", itemsError);
    return NextResponse.json(
      { error: "Failed to load conversion batch" },
      { status: 500 },
    );
  }

  const items = await Promise.all(
    ((itemRows ?? []) as BatchItemRow[]).map(async (item) => {
      if (!item.outline_image_path) return { ...item, outline_url: null };
      const { data: signed } = await supabase.storage
        .from("outlines")
        .createSignedUrl(item.outline_image_path, 3600);
      return { ...item, outline_url: signed?.signedUrl ?? null };
    }),
  );

  return NextResponse.json({ batch, items });
}
