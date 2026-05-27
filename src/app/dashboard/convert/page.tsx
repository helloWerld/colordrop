"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UploadConsentCheckbox } from "@/components/upload-consent-checkbox";
import { Image as ImageIcon, Wand2 } from "lucide-react";

type Credits = {
  free_remaining: number;
  paid_credits: number;
};

type SelectedImage = {
  id: string;
  file: File;
  previewUrl: string;
  uploadStatus: "waiting" | "uploading" | "uploaded" | "failed";
  uploadPath?: string;
  error?: string;
};

type BatchStatus = "pending" | "processing" | "completed" | "partial" | "failed";

type Batch = {
  id: string;
  status: BatchStatus;
  total_count: number;
  completed_count: number;
  failed_count: number;
};

type BatchItem = {
  id: string;
  item_index: number;
  status: "pending" | "processing" | "completed" | "failed";
  saved_conversion_id: string | null;
  outline_url: string | null;
  error_message: string | null;
};

const STORAGE_KEY = "colordrop.oneOffConversionBatchId";
const MAX_BATCH_IMAGES = 10;

function isTerminalStatus(status: BatchStatus) {
  return status === "completed" || status === "partial" || status === "failed";
}

export default function ConvertPage() {
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([]);
  const [uploadConsent, setUploadConsent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credits, setCredits] = useState<Credits | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const processingRef = useRef(false);
  const selectedImagesRef = useRef<SelectedImage[]>([]);

  const loadCredits = useCallback(async () => {
    const res = await fetch("/api/credits");
    if (res.ok) {
      const data = await res.json();
      setCredits(data);
    }
  }, []);

  const loadBatch = useCallback(async (batchId: string) => {
    const res = await fetch(`/api/conversion-batches/${batchId}`);
    if (!res.ok) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    const data = await res.json();
    setBatch(data.batch ?? null);
    setBatchItems(data.items ?? []);
    return data.batch as Batch | null;
  }, []);

  const processBatch = useCallback(
    async (batchId: string) => {
      if (processingRef.current) return;
      processingRef.current = true;
      setLoading(true);
      setError(null);
      try {
        while (true) {
          const current = await loadBatch(batchId);
          if (!current || isTerminalStatus(current.status)) break;

          const res = await fetch(`/api/conversion-batches/${batchId}/process`, {
            method: "POST",
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error ?? "Failed to process batch");
          }
        }
        await loadBatch(batchId);
        await loadCredits();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong");
        await loadCredits();
      } finally {
        processingRef.current = false;
        setLoading(false);
      }
    },
    [loadBatch, loadCredits],
  );

  useEffect(() => {
    void loadCredits();
    const existingBatchId = localStorage.getItem(STORAGE_KEY);
    if (existingBatchId) {
      void loadBatch(existingBatchId).then((existingBatch) => {
        if (existingBatch && !isTerminalStatus(existingBatch.status)) {
          void processBatch(existingBatchId);
        }
      });
    }
  }, [loadBatch, loadCredits, processBatch]);

  useEffect(() => {
    selectedImagesRef.current = selectedImages;
  }, [selectedImages]);

  useEffect(() => {
    return () => {
      selectedImagesRef.current.forEach((image) =>
        URL.revokeObjectURL(image.previewUrl),
      );
    };
  }, []);

  const totalCredits =
    credits != null ? credits.free_remaining + credits.paid_credits : 0;
  const completedItems = batchItems.filter((item) => item.status === "completed");
  const hasResults = completedItems.length > 0;

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    selectedImages.forEach((image) => URL.revokeObjectURL(image.previewUrl));
    const limitedFiles = files.slice(0, MAX_BATCH_IMAGES);
    setSelectedImages(
      limitedFiles.map((file) => ({
        id: crypto.randomUUID(),
        file,
        previewUrl: URL.createObjectURL(file),
        uploadStatus: "waiting",
      })),
    );
    setBatch(null);
    setBatchItems([]);
    setUploadConsent(false);
    setError(
      files.length > MAX_BATCH_IMAGES
        ? `Only the first ${MAX_BATCH_IMAGES} images were selected.`
        : null,
    );
  };

  const clearSelection = () => {
    selectedImages.forEach((image) => URL.revokeObjectURL(image.previewUrl));
    setSelectedImages([]);
    setUploadConsent(false);
    setError(null);
  };

  const startNewConversion = () => {
    clearSelection();
    setBatch(null);
    setBatchItems([]);
    localStorage.removeItem(STORAGE_KEY);
    void loadCredits();
  };

  const handleConvert = async () => {
    if (selectedImages.length === 0) {
      setError("Please select at least one image.");
      return;
    }
    if (!uploadConsent) {
      setError("Please confirm the upload agreement before converting.");
      return;
    }
    if (selectedImages.length > totalCredits) {
      setError(
        `You need ${selectedImages.length} credits to convert these images. You have ${totalCredits}.`,
      );
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const uploadedPaths: string[] = [];
      for (const selected of selectedImages) {
        setSelectedImages((prev) =>
          prev.map((image) =>
            image.id === selected.id
              ? { ...image, uploadStatus: "uploading", error: undefined }
              : image,
          ),
        );
        const formData = new FormData();
        formData.append("file", selected.file);
        formData.append("upload_consent", "true");
        const uploadRes = await fetch("/api/upload", {
          method: "POST",
          body: formData,
        });
        if (!uploadRes.ok) {
          const data = await uploadRes.json().catch(() => ({}));
          const message = data.error || "Upload failed";
          setSelectedImages((prev) =>
            prev.map((image) =>
              image.id === selected.id
                ? { ...image, uploadStatus: "failed", error: message }
                : image,
            ),
          );
          throw new Error(message);
        }
        const { path } = await uploadRes.json();
        uploadedPaths.push(path);
        setSelectedImages((prev) =>
          prev.map((image) =>
            image.id === selected.id
              ? { ...image, uploadStatus: "uploaded", uploadPath: path }
              : image,
          ),
        );
      }

      const batchRes = await fetch("/api/conversion-batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storage_paths: uploadedPaths,
          conversion_context: "one_off",
        }),
      });
      const batchData = await batchRes.json().catch(() => ({}));
      if (!batchRes.ok) {
        throw new Error(
          batchData.message || batchData.error || "Failed to start batch",
        );
      }
      const batchId = batchData.batch?.id;
      if (typeof batchId !== "string") {
        throw new Error("Invalid batch response");
      }
      localStorage.setItem(STORAGE_KEY, batchId);
      setBatch(batchData.batch);
      await processBatch(batchId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      await loadCredits();
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <Link
          href="/dashboard"
          className="text-sm font-medium text-primary hover:underline"
        >
          ← Back to Dashboard
        </Link>
        <h1 className="mt-2 font-heading text-2xl font-bold text-foreground">
          Convert Images
        </h1>
        <p className="mt-1 text-muted-foreground">
          Use one credit per photo to make printable coloring pages. Results are
          saved to My Saved Pages.
        </p>
      </div>

      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <label className="block font-medium text-foreground">Images</label>
        {credits != null && (
          <div className="mt-4 flex w-full flex-row items-center justify-between rounded-xl border border-primary bg-primary/5 px-3 py-2">
            <p className="text-base font-bold text-primary">
              {totalCredits} credits available
            </p>
            <a
              href="/dashboard/buy-credits"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-primary hover:underline"
            >
              Buy credits →
            </a>
          </div>
        )}

        <div className="mt-4">
          <label
            className={`flex cursor-pointer flex-row items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 ${
              loading ? "pointer-events-none opacity-50" : ""
            }`}
          >
            <ImageIcon className="h-4 w-4" aria-hidden />
            Select up to {MAX_BATCH_IMAGES} images
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              disabled={loading}
              multiple
              onChange={handleFileSelect}
            />
          </label>
        </div>

        {selectedImages.length > 0 && (
          <div className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {selectedImages.map((image, index) => (
                <div
                  key={image.id}
                  className="rounded-xl border border-border bg-muted/20 p-3"
                >
                  <img
                    src={image.previewUrl}
                    alt={`Original preview ${index + 1}`}
                    className="aspect-square w-full rounded-lg border border-border object-contain"
                  />
                  <p className="mt-2 text-xs capitalize text-muted-foreground">
                    {image.uploadStatus}
                  </p>
                  {image.error && (
                    <p className="mt-1 text-xs text-destructive">{image.error}</p>
                  )}
                </div>
              ))}
            </div>

            <p className="text-sm text-amber-600 dark:text-amber-500">
              This batch uses {selectedImages.length} credit
              {selectedImages.length === 1 ? "" : "s"}.
            </p>
            {error && <p className="text-sm text-destructive">{error}</p>}

            <div className="max-w-xl">
              <UploadConsentCheckbox
                id="convert-upload-consent"
                checked={uploadConsent}
                onCheckedChange={setUploadConsent}
                disabled={loading}
              />
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={handleConvert}
                disabled={
                  loading ||
                  totalCredits === 0 ||
                  !uploadConsent ||
                  selectedImages.length === 0
                }
                className="flex flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                <Wand2 className="h-4 w-4" aria-hidden />
                {loading ? "Converting…" : "Convert selected images"}
              </button>
              <button
                type="button"
                onClick={clearSelection}
                disabled={loading}
                className="rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted/50 disabled:opacity-50"
              >
                Change images
              </button>
            </div>
          </div>
        )}
      </div>

      {batch && (
        <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-heading font-semibold text-foreground">
                Batch progress
              </h2>
              <p className="text-sm text-muted-foreground">
                {batch.completed_count} of {batch.total_count} converted
                {batch.failed_count > 0
                  ? ` · ${batch.failed_count} failed`
                  : ""}
              </p>
            </div>
            {!isTerminalStatus(batch.status) && (
              <span className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1 text-xs text-muted-foreground">
                <span
                  className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-primary border-t-transparent"
                  aria-hidden
                />
                Processing
              </span>
            )}
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {batchItems.map((item, index) => (
              <div
                key={item.id}
                className="overflow-hidden rounded-2xl border border-border bg-muted/20"
              >
                <div className="aspect-square bg-background">
                  {item.outline_url ? (
                    <img
                      src={item.outline_url}
                      alt={`Coloring page ${index + 1}`}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground">
                      {item.status === "failed"
                        ? "Conversion failed"
                        : item.status === "processing"
                          ? "Processing with AI…"
                          : "Queued"}
                    </div>
                  )}
                </div>
                <div className="space-y-2 p-3">
                  <p className="text-sm font-medium capitalize text-foreground">
                    {item.status}
                  </p>
                  {item.error_message && (
                    <p className="text-xs text-destructive">
                      {item.error_message}
                    </p>
                  )}
                  {item.outline_url && (
                    <a
                      href={item.outline_url}
                      download="coloring-page.png"
                      target="_blank"
                      rel="noreferrer"
                      className="block rounded-lg border border-border bg-background px-3 py-2 text-center text-sm font-medium hover:bg-muted/50"
                    >
                      Download / Print
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>

          {hasResults && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <Link
                href="/dashboard/books/new"
                className="rounded-lg border border-border bg-background px-4 py-2 text-center text-sm font-medium hover:bg-muted/50"
              >
                Add to Book
              </Link>
              <Link
                href="/dashboard/saved-pages"
                className="rounded-lg border border-border bg-background px-4 py-2 text-center text-sm font-medium hover:bg-muted/50"
              >
                View Your Saved Pages
              </Link>
              <button
                type="button"
                onClick={startNewConversion}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                Convert another batch
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
