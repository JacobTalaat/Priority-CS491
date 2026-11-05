import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockEnv,
  mockSyncRunFindUnique,
  mockSyncFailureFindMany,
  mockSyncRunUpdateMany,
  mockFetch,
} = vi.hoisted(() => ({
  mockEnv: { webhookUrl: undefined as string | undefined },
  mockSyncRunFindUnique: vi.fn(),
  mockSyncFailureFindMany: vi.fn(),
  mockSyncRunUpdateMany: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    get syncAlertWebhookUrl() {
      return mockEnv.webhookUrl ?? null;
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    syncRun: { findUnique: mockSyncRunFindUnique, updateMany: mockSyncRunUpdateMany },
    syncFailure: { findMany: mockSyncFailureFindMany },
  },
}));

import { alertFinishedRun } from "./sync-alerts";

const WEBHOOK_URL = "https://discord.com/api/webhooks/12345/really-a-secret";
const RUN_ID = "run-1";

function finishedRun(overrides: Record<string, unknown> = {}) {
  return {
    day: "2026-11-05",
    finishedAt: new Date("2026-11-05T05:00:00Z"),
    usersTotal: 41,
    usersFailed: 3,
    ...overrides,
  };
}

function jsonResponse(status: number) {
  return new Response(null, { status });
}

function loggedLines(): string[] {
  return (console.error as ReturnType<typeof vi.fn>).mock.calls.map((call) =>
    call.map((arg) => String(arg)).join(" ")
  );
}

describe("alertFinishedRun", () => {
  beforeEach(() => {
    mockEnv.webhookUrl = undefined;
    mockSyncRunFindUnique.mockReset().mockResolvedValue(finishedRun());
    mockSyncFailureFindMany.mockReset().mockResolvedValue([
      { kind: "unauthorized" },
      { kind: "network" },
      { kind: "unauthorized" },
    ]);
    mockSyncRunUpdateMany.mockReset().mockResolvedValue({ count: 1 });
    mockFetch.mockReset().mockResolvedValue(jsonResponse(204));
    vi.stubGlobal("fetch", mockFetch);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("skips an unfinished run without claiming, logging or fetching", async () => {
    mockSyncRunFindUnique.mockResolvedValue(finishedRun({ finishedAt: null }));
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("skipped");
    expect(mockSyncRunUpdateMany).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("skips a missing run", async () => {
    mockSyncRunFindUnique.mockResolvedValue(null);
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("skipped");
    expect(mockSyncRunUpdateMany).not.toHaveBeenCalled();
  });

  it("sends nothing for a run that finished with zero failures", async () => {
    mockSyncRunFindUnique.mockResolvedValue(finishedRun({ usersFailed: 0 }));
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("skipped");
    expect(mockSyncRunUpdateMany).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("skips without posting when another tick already claimed the alert", async () => {
    mockSyncRunUpdateMany.mockResolvedValue({ count: 0 });
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("skipped");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("posts the exact summary with kinds sorted by count desc then name and no mentions", async () => {
    mockEnv.webhookUrl = WEBHOOK_URL;
    mockSyncFailureFindMany.mockResolvedValue([
      { kind: "http" },
      { kind: "network" },
      { kind: "timeout" },
      { kind: "unauthorized" },
      { kind: "unauthorized" },
      { kind: "timeout" },
      { kind: "timeout" },
      { kind: "http" },
    ]);
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("posted");
    const expected =
      "Priority daily sync 2026-11-05: 3 of 41 students failed (timeout 3, http 2, unauthorized 2, network 1). Details: GET /api/jobs/daily-sync/runs";
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(WEBHOOK_URL);
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).redirect).toBe("error");
    expect((init as RequestInit).signal).toBeDefined();
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      content: expected,
      allowed_mentions: { parse: [] },
    });
    expect(console.error).toHaveBeenCalledWith(`daily-sync alert: ${expected}`);
  });

  it("logs the same summary when no webhook is configured and never fetches", async () => {
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("logged");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "daily-sync alert: Priority daily sync 2026-11-05: 3 of 41 students failed (unauthorized 2, network 1). Details: GET /api/jobs/daily-sync/runs"
    );
  });

  it("falls back to logged when the webhook answers non-2xx and never logs the URL", async () => {
    mockEnv.webhookUrl = WEBHOOK_URL;
    mockFetch.mockResolvedValue(jsonResponse(400));
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("logged");
    expect(console.error).toHaveBeenCalledWith("daily-sync alert: webhook post failed");
    for (const line of loggedLines()) {
      expect(line).not.toContain("discord.com");
      expect(line).not.toContain("really-a-secret");
    }
  });

  it("falls back to logged when the webhook times out or the network fails", async () => {
    mockEnv.webhookUrl = WEBHOOK_URL;
    mockFetch.mockRejectedValue(new DOMException("The operation was aborted.", "AbortError"));
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("logged");
    expect(console.error).toHaveBeenCalledWith("daily-sync alert: webhook post failed");

    mockFetch.mockRejectedValue(new TypeError("fetch failed"));
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("logged");
    expect(console.error).toHaveBeenCalledWith("daily-sync alert: webhook post failed");
  });

  it("the summary never carries a user id or run id", async () => {
    await expect(alertFinishedRun(RUN_ID)).resolves.toBe("logged");
    for (const line of loggedLines()) {
      expect(line).not.toMatch(/user-/);
      expect(line).not.toContain(RUN_ID);
    }
  });
});
