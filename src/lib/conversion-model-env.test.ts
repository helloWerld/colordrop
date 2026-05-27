import { describe, expect, it, vi } from "vitest";
import { getGeminiImageConversionModel } from "@/lib/conversion-model-env";

describe("image conversion model env", () => {
  it("keeps the current Gemini default", () => {
    expect(
      getGeminiImageConversionModel({ NODE_ENV: "test" } as NodeJS.ProcessEnv),
    ).toBe("gemini-2.5-flash-image");
  });

  it("rejects the deprecated Gemini 2.0 image model", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(
      getGeminiImageConversionModel({
        NODE_ENV: "test",
        GEMINI_IMAGE_CONVERSION_MODEL:
          "gemini-2.0-flash-preview-image-generation",
      } as NodeJS.ProcessEnv),
    ).toBe("gemini-2.5-flash-image");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Unknown GEMINI_IMAGE_CONVERSION_MODEL"),
    );

    warn.mockRestore();
  });
});
