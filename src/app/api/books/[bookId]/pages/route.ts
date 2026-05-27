import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase";
import {
  BOOK_LOCKED_FOR_EDITING_ERROR,
  isBookLockedForEditing,
} from "@/lib/print-snapshot";
import { bulkBookPagesBodySchema } from "@/lib/validators";

type SavedConversionRow = {
  id: string;
  original_image_path: string;
  outline_image_path: string;
};

type PageRow = {
  id: string;
  position: number;
  outline_image_path: string;
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bookId: string }> },
) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { bookId } = await params;
  const supabase = createServerSupabaseClient();
  const { data: book, error: bookErr } = await supabase
    .from("books")
    .select("id, page_tier")
    .eq("id", bookId)
    .eq("user_id", userId)
    .single();

  if (bookErr || !book) {
    return NextResponse.json({ error: "Book not found" }, { status: 404 });
  }

  if (await isBookLockedForEditing(supabase, bookId)) {
    return NextResponse.json(
      { error: BOOK_LOCKED_FOR_EDITING_ERROR },
      { status: 409 },
    );
  }

  const maxPages = book.page_tier ?? 128;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = bulkBookPagesBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const ids = parsed.data.saved_conversion_ids?.length
    ? parsed.data.saved_conversion_ids
    : parsed.data.saved_conversion_id
      ? [parsed.data.saved_conversion_id]
      : [];
  const savedConversionIds = Array.from(new Set(ids));

  if (savedConversionIds.length > 0) {
    if (savedConversionIds.length !== ids.length) {
      return NextResponse.json(
        { error: "Duplicate saved pages cannot be added in the same request." },
        { status: 400 },
      );
    }

    const { data: conversions } = await supabase
      .from("saved_conversions")
      .select("id, original_image_path, outline_image_path")
      .in("id", savedConversionIds)
      .eq("user_id", userId)
      .returns<SavedConversionRow[]>();

    if (!conversions || conversions.length !== savedConversionIds.length) {
      return NextResponse.json(
        { error: "Saved conversion not found" },
        { status: 404 },
      );
    }
    const { count } = await supabase
      .from("pages")
      .select("id", { count: "exact", head: true })
      .eq("book_id", bookId);
    const currentCount = count ?? 0;
    if (currentCount + savedConversionIds.length > maxPages) {
      return NextResponse.json(
        {
          error: `This book has a maximum of ${maxPages} pages (${maxPages} images). Select fewer images or remove pages first.`,
        },
        { status: 400 },
      );
    }

    const conversionsById = new Map(
      conversions.map((conversion) => [conversion.id, conversion]),
    );
    const rows = savedConversionIds.map((id, index) => {
      const conversion = conversionsById.get(id);
      if (!conversion) throw new Error("Saved conversion not found");
      return {
        book_id: bookId,
        position: currentCount + index + 1,
        saved_conversion_id: id,
        original_image_path: conversion.original_image_path,
        outline_image_path: conversion.outline_image_path,
        conversion_status: "completed",
        credit_value_cents: null,
      };
    });

    const { data: pages, error: pageErr } = await supabase
      .from("pages")
      .insert(rows)
      .select()
      .returns<PageRow[]>();
    if (pageErr || !pages) {
      return NextResponse.json(
        { error: "Failed to add page" },
        { status: 500 },
      );
    }
    await supabase
      .from("books")
      .update({
        page_count: currentCount + pages.length,
        updated_at: new Date().toISOString(),
      })
      .eq("id", bookId);

    const pagesWithUrls = await Promise.all(
      pages.map(async (page) => {
        const { data: signed } = await supabase.storage
          .from("outlines")
          .createSignedUrl(page.outline_image_path, 3600);
        return { ...page, outline_url: signed?.signedUrl ?? null };
      }),
    );

    return NextResponse.json({
      page: pagesWithUrls[0] ?? null,
      pages: pagesWithUrls,
    });
  }

  return NextResponse.json(
    { error: "Send saved_conversion_id or saved_conversion_ids to add from library" },
    { status: 400 },
  );
}
