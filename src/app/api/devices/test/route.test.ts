import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TEST_SENDS, resetTestSendLimitForTests } from "@/lib/push-test-limit";

const mocks = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockDeviceFindMany: vi.fn(),
  mockDeviceDeleteMany: vi.fn(),
  mockSendApplePush: vi.fn(),
  mockPushFindMany: vi.fn(),
  mockSendPush: vi.fn(),
  envMock: {} as Record<string, unknown>,
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mocks.mockVerifyAccessToken,
}));

vi.mock("@/lib/env", () => ({
  env: mocks.envMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.mockUserFindUnique },
    deviceToken: { findMany: mocks.mockDeviceFindMany, deleteMany: mocks.mockDeviceDeleteMany },
    pushSubscription: { findMany: mocks.mockPushFindMany },
  },
}));

vi.mock("@/lib/apple-push", () => ({
  sendApplePush: mocks.mockSendApplePush,
}));

vi.mock("@/lib/web-push", () => ({
  sendPush: mocks.mockSendPush,
}));

import { POST } from "./route";
import { POST as pushTestPost } from "@/app/api/push/test/route";

const APNS_CONFIG = {
  keyId: "KEY1234567",
  teamId: "TEAM123456",
  privateKeyPem: "-----BEGIN PRIVATE KEY-----",
  bundleId: "edu.priority.app",
  environment: "sandbox" as const,
};

function request(withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer app-token");
  }
  return new Request("http://localhost/api/devices/test", { method: "POST", headers });
}

function device(id: string) {
  return { id, token: `${id}-token`.padEnd(64, "0") };
}

function webSubscription(index: string) {
  return { id: index, endpoint: `https://push.example/${index}`, p256dh: "k", auth: "a" };
}

function pushTestRequest() {
  return new Request("http://localhost/api/push/test", {
    method: "POST",
    headers: { Authorization: "Bearer app-token" },
  });
}

// env.apns is a getter on the real object, so the mock switches between a
// plain value and a throwing getter through defineProperty.
function setApns(value: unknown): void {
  Object.defineProperty(mocks.envMock, "apns", {
    value,
    configurable: true,
    writable: true,
  });
}

function breakApnsAndThrow(message: string): void {
  Object.defineProperty(mocks.envMock, "apns", {
    get() {
      throw new Error(message);
    },
    configurable: true,
  });
}

describe("POST /api/devices/test", () => {
  beforeEach(() => {
    resetTestSendLimitForTests();
    setApns(APNS_CONFIG);
    mocks.mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mocks.mockUserFindUnique
      .mockReset()
      .mockResolvedValue({ id: "user-1", email: "student@example.com" });
    mocks.mockDeviceFindMany.mockReset().mockResolvedValue([]);
    mocks.mockDeviceDeleteMany.mockReset().mockResolvedValue({ count: 1 });
    mocks.mockSendApplePush.mockReset().mockResolvedValue("sent");
    mocks.mockPushFindMany.mockReset().mockResolvedValue([]);
    mocks.mockSendPush.mockReset().mockResolvedValue("sent");
  });

  it("returns 401 without a bearer token and sends nothing", async () => {
    const res = await POST(request(false));
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mocks.mockDeviceFindMany).not.toHaveBeenCalled();
    expect(mocks.mockSendApplePush).not.toHaveBeenCalled();
  });

  it("returns 503 and refunds the slot when Apple push is not configured", async () => {
    setApns(null);
    const res = await POST(request());
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "Apple push is not set up on this server.",
    });
    expect(mocks.mockDeviceFindMany).not.toHaveBeenCalled();
    expect(mocks.mockSendApplePush).not.toHaveBeenCalled();
    for (let index = 0; index < MAX_TEST_SENDS; index += 1) {
      expect((await POST(request())).status).toBe(503);
    }
    setApns(APNS_CONFIG);
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    expect((await POST(request())).status).toBe(200);
  });

  it("a throwing apns getter is a refunded 500", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    breakApnsAndThrow("Boolean test for the answer");
    const res = await POST(request());
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: "Couldn't send a test notification right now.",
    });
    expect(mocks.mockDeviceFindMany).not.toHaveBeenCalled();
    expect(mocks.mockSendApplePush).not.toHaveBeenCalled();
    // The slot was given back, so a full budget remains.
    setApns(APNS_CONFIG);
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    for (let index = 0; index < MAX_TEST_SENDS; index += 1) {
      expect((await POST(request())).status).toBe(200);
    }
    expect((await POST(request())).status).toBe(429);
    errorSpy.mockRestore();
  });

  it("a device lookup that rejects is a refunded 500", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.mockDeviceFindMany.mockRejectedValue(new Error("db unreachable"));
    const res = await POST(request());
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: "Couldn't send a test notification right now.",
    });
    expect(mocks.mockSendApplePush).not.toHaveBeenCalled();
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    for (let index = 0; index < MAX_TEST_SENDS; index += 1) {
      expect((await POST(request())).status).toBe(200);
    }
    expect((await POST(request())).status).toBe(429);
    errorSpy.mockRestore();
  });

  it("shares the test budget with POST /api/push/test", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mocks.mockPushFindMany.mockResolvedValue([webSubscription("sub-1")]);
    expect((await pushTestPost(pushTestRequest())).status).toBe(200);
    expect((await POST(request())).status).toBe(200);
    expect((await pushTestPost(pushTestRequest())).status).toBe(200);
    const res = await POST(request());
    expect(res.status).toBe(429);
    expect(mocks.mockSendApplePush).toHaveBeenCalledTimes(1);
    expect(mocks.mockSendPush).toHaveBeenCalledTimes(2);
  });

  it("scopes the lookup to the caller's devices, newest first", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await POST(request());
    expect(mocks.mockDeviceFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      orderBy: { updatedAt: "desc" },
      select: { id: true, token: true },
    });
  });

  it("returns 404 when the caller has no registered device", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([]);
    const res = await POST(request());
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toHaveProperty("error");
    expect(mocks.mockSendApplePush).not.toHaveBeenCalled();
  });

  it("a check without devices refunds the rate limit", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([]);
    for (let index = 0; index < 5; index += 1) {
      expect((await POST(request())).status).toBe(404);
    }
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    const res = await POST(request());
    expect(res.status).toBe(200);
  });

  it("sends exactly one push to the newest device with the fixed test message", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-new"), device("dev-old")]);
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(mocks.mockSendApplePush).toHaveBeenCalledTimes(1);
    expect(mocks.mockSendApplePush).toHaveBeenCalledWith(device("dev-new"), {
      title: "Priority",
      body: "Notifications are on.",
      url: "/today",
    });
  });

  it("counts a removed device token instead of a sent one", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mocks.mockSendApplePush.mockResolvedValue("removed");
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ sent: 0, failed: 0, removed: 1 });
  });

  it("a send that explodes is counted as a failure, not a 500", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mocks.mockSendApplePush.mockRejectedValue(new Error("boom: dev-1-token leaked"));
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ sent: 0, failed: 1, removed: 0 });
    expect(errorSpy.mock.calls.flat().join("\n")).toBe("Apple push send failed.");
    errorSpy.mockRestore();
  });

  it("limits the caller to three sends per window", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    for (let index = 0; index < MAX_TEST_SENDS; index += 1) {
      expect((await POST(request())).status).toBe(200);
    }
    const res = await POST(request());
    expect(res.status).toBe(429);
    await expect(res.json()).resolves.toHaveProperty("error");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(mocks.mockSendApplePush).toHaveBeenCalledTimes(MAX_TEST_SENDS);
  });

  it("limits one account without affecting another", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    for (let index = 0; index < MAX_TEST_SENDS; index += 1) {
      await POST(request());
    }
    mocks.mockVerifyAccessToken.mockResolvedValue({
      authUserId: "auth-user-2",
      email: "other@example.com",
    });
    mocks.mockUserFindUnique.mockResolvedValue({
      id: "user-2",
      email: "other@example.com",
    });
    const other = await POST(request());
    expect(other.status).toBe(200);
  });

  it("with one slot left, two parallel requests yield one 200 and one 429", async () => {
    mocks.mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await POST(request());
    await POST(request());
    const [first, second] = await Promise.all([POST(request()), POST(request())]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 429]);
  });
});
