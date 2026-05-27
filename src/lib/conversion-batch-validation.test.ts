import { describe, expect, it } from "vitest";
import {
  bulkBookPagesBodySchema,
  conversionBatchCreateBodySchema,
  MAX_BATCH_IMAGES,
} from "./validators";

const uuid = "11111111-1111-4111-8111-111111111111";

describe("conversion batch validation", () => {
  it("accepts up to ten storage paths for a batch", () => {
    const result = conversionBatchCreateBodySchema.safeParse({
      storage_paths: Array.from(
        { length: MAX_BATCH_IMAGES },
        (_, index) => `user/image-${index}.png`,
      ),
      conversion_context: "one_off",
    });

    expect(result.success).toBe(true);
  });

  it("rejects batches larger than ten images", () => {
    const result = conversionBatchCreateBodySchema.safeParse({
      storage_paths: Array.from(
        { length: MAX_BATCH_IMAGES + 1 },
        (_, index) => `user/image-${index}.png`,
      ),
      conversion_context: "one_off",
    });

    expect(result.success).toBe(false);
  });

  it("accepts bulk saved conversions for book pages", () => {
    const result = bulkBookPagesBodySchema.safeParse({
      saved_conversion_ids: [uuid],
    });

    expect(result.success).toBe(true);
  });
});
