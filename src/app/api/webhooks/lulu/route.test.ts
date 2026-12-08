import { createHmac } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const headerState = vi.hoisted(() => ({
  current: new Headers(),
}));

vi.mock("next/headers", () => ({
  headers: async () => headerState.current,
}));

const supabaseUpdateMock = vi.fn();
const supabaseUpdateEqMock = vi.fn();
const supabaseEqMock = vi.fn();
const supabaseSelectMock = vi.fn();
const supabaseLimitMock = vi.fn();
const supabaseSingleMock = vi.fn();

vi.mock("@/lib/supabase", () => ({
  createServerSupabaseClient: () => ({
    from: () => ({
      select: supabaseSelectMock,
      update: supabaseUpdateMock,
    }),
    storage: { from: () => ({ remove: vi.fn() }) },
  }),
}));

vi.mock("@/lib/lulu", () => ({
  getPrintJobStatus: vi.fn(async () => null),
}));

vi.mock("@/lib/email", () => ({
  getEmailForUserId: vi.fn(async () => null),
  sendShippingNotification: vi.fn(async () => undefined),
}));

vi.mock("@/lib/integration-events", () => ({
  logIntegrationEvent: vi.fn(async () => undefined),
}));

function luluSignature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

describe("POST /api/webhooks/lulu", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    delete process.env.LULU_WEBHOOK_SECRET;
    vi.stubEnv("NODE_ENV", "test");
    headerState.current = new Headers();

    supabaseSelectMock.mockReturnValue({ eq: supabaseEqMock });
    supabaseEqMock.mockReturnValue({
      limit: supabaseLimitMock,
      single: supabaseSingleMock,
    });
    supabaseLimitMock.mockResolvedValue({
      data: [{ id: "order-123", lulu_status: "CREATED" }],
      error: null,
    });
    supabaseSingleMock.mockResolvedValue({
      data: {
        user_id: null,
        lulu_tracking_id: null,
        lulu_tracking_url: null,
      },
      error: null,
    });
    supabaseUpdateMock.mockReturnValue({ eq: supabaseUpdateEqMock });
    supabaseUpdateEqMock.mockResolvedValue({ data: null, error: null });
  });

  it("returns 500 in production when secret is missing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.LULU_WEBHOOK_SECRET;

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/webhooks/lulu", {
      method: "POST",
      body: JSON.stringify({ print_job_id: 123, status: "SHIPPED" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(500);
  });

  it("returns 400 in production when signature is invalid", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.LULU_WEBHOOK_SECRET = "secret";
    headerState.current = new Headers([["Lulu-HMAC-SHA256", "not-valid"]]);

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/webhooks/lulu", {
      method: "POST",
      body: JSON.stringify({
        topic: "PRINT_JOB_STATUS_CHANGED",
        data: { print_job_id: 123, status: "SHIPPED" },
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("updates an order from a valid documented wrapped payload", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.LULU_WEBHOOK_SECRET = "secret";
    const body = JSON.stringify({
      topic: "PRINT_JOB_STATUS_CHANGED",
      data: {
        print_job_id: 123,
        external_id: "order-123",
        status: { name: "IN_PRODUCTION" },
      },
    });
    headerState.current = new Headers([
      ["Lulu-HMAC-SHA256", luluSignature(body, "secret")],
    ]);

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/webhooks/lulu", {
      method: "POST",
      body,
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(supabaseUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ lulu_status: "IN_PRODUCTION" }),
    );
    expect(supabaseUpdateEqMock).toHaveBeenCalledWith("id", "order-123");
  });

  it("stores shipped tracking from line item messages", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.LULU_WEBHOOK_SECRET = "secret";
    const body = JSON.stringify({
      topic: "PRINT_JOB_STATUS_CHANGED",
      data: {
        print_job_id: 123,
        status: { name: "SHIPPED" },
        line_item_statuses: [
          {
            messages: {
              tracking_id: "track-123",
              tracking_urls: ["https://tracking.example/track-123"],
            },
          },
        ],
      },
    });
    headerState.current = new Headers([
      ["Lulu-HMAC-SHA256", `sha256=${luluSignature(body, "secret")}`],
    ]);

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/webhooks/lulu", {
      method: "POST",
      body,
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(supabaseUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lulu_status: "SHIPPED",
        lulu_tracking_id: "track-123",
        lulu_tracking_url: "https://tracking.example/track-123",
        status: "shipped",
      }),
    );
  });
});

