import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPushFindMany, mockDeviceFindMany, mockSendPush, mockSendApplePush, mockEnv } = vi.hoisted(() => ({
  mockPushFindMany: vi.fn(),
  mockDeviceFindMany: vi.fn(),
  mockSendPush: vi.fn(),
  mockSendApplePush: vi.fn(),
  mockEnv: { apns: null as { keyId: string } | null },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    pushSubscription: { findMany: mockPushFindMany },
    deviceToken: { findMany: mockDeviceFindMany },
  },
}));

vi.mock("@/lib/web-push", () => ({
  sendPush: mockSendPush,
}));

vi.mock("@/lib/apple-push", () => ({
  sendApplePush: mockSendApplePush,
}));

vi.mock("@/lib/env", () => ({
  env: mockEnv,
}));

import { sendToUser } from "./notify";

const MESSAGE = { title: "Grade posted", body: "Grade posted: Lab (CS 101) — 8/10.", url: "/classes" };
const OPTIONS = { ttlSeconds: 7200 };

function subscription(id: string) {
  return { id, endpoint: `https://push.example/${id}`, p256dh: "k", auth: "a" };
}

function device(id: string) {
  return { id, token: `${id}-token`.padStart(64, "a") };
}

describe("sendToUser", () => {
  beforeEach(() => {
    Object.defineProperty(mockEnv, "apns", { value: null, writable: true, configurable: true });
    mockPushFindMany.mockReset().mockResolvedValue([]);
    mockDeviceFindMany.mockReset().mockResolvedValue([]);
    mockSendPush.mockReset().mockResolvedValue("sent");
    mockSendApplePush.mockReset().mockResolvedValue("sent");
  });

  it("sends only through Apple push when the student has both channels registered", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockPushFindMany.mockResolvedValue([subscription("sub-1"), subscription("sub-2")]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 2,
      failed: 0,
      removed: 0,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
    expect(mockSendApplePush.mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual([
      "dev-1",
      "dev-2",
    ]);
  });

  it("passes the Apple target exactly as the device's id and token", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await sendToUser("user-1", MESSAGE);
    expect(mockSendApplePush.mock.calls[0][0]).toEqual({ id: "dev-1", token: device("dev-1").token });
  });

  it("sends to every saved subscription with channel web when the student has no device token", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    const subs = [subscription("sub-1"), subscription("sub-2"), subscription("sub-3")];
    mockPushFindMany.mockResolvedValue(subs);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 3,
      failed: 0,
      removed: 0,
      channel: "web",
    });
    expect(mockSendApplePush).not.toHaveBeenCalled();
    for (const sub of subs) {
      expect(mockSendPush).toHaveBeenCalledWith(sub, MESSAGE, ...([] as unknown[]));
    }
  });

  it("falls back to the website when Apple push is not configured, even with a device saved", async () => {
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 0,
      removed: 0,
      channel: "web",
    });
    expect(mockSendApplePush).not.toHaveBeenCalled();
  });

  it("falls back to the website and logs a fixed line when the Apple configuration is invalid", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(mockEnv, "apns", {
      configurable: true,
      get() {
        throw new Error("Apple push is only partly configured. Set APNS_KEY_ID too.");
      },
    });
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 0,
      removed: 0,
      channel: "web",
    });
    expect(mockSendApplePush).not.toHaveBeenCalled();
    const logged = errorSpy.mock.calls.filter((call) =>
      call.includes("Apple push is misconfigured; using web push."),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(["Apple push is misconfigured; using web push."]);
    errorSpy.mockRestore();
  });

  it("returns all zeros with channel none when the student has nothing to send to", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 0,
      removed: 0,
      channel: "none",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
    expect(mockSendApplePush).not.toHaveBeenCalled();
  });

  it("sends through Apple push with channel ios when there are no web subscriptions", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 0,
      removed: 0,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("ends with channel none and removes counted when every Apple device is gone and there are no subscriptions", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendApplePush.mockResolvedValue("removed");
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 0,
      removed: 2,
      channel: "none",
    });
    expect(mockSendApplePush).toHaveBeenCalledTimes(2);
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("falls back to the website in the same call when every Apple device turned out to be gone", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendApplePush.mockResolvedValue("removed");
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 0,
      removed: 2,
      channel: "web",
    });
    expect(mockSendApplePush.mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual([
      "dev-1",
      "dev-2",
    ]);
    expect(mockSendPush).toHaveBeenCalledTimes(1);
  });

  it("stays on the Apple channel when only some of the devices were removed", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendApplePush.mockResolvedValueOnce("removed").mockResolvedValueOnce("sent");
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 0,
      removed: 1,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("does not fall back to the website when an Apple send failed transiently", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mockSendApplePush.mockResolvedValue("failed");
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 1,
      removed: 0,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("does not fall back to the website when one Apple device was removed and another failed", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendApplePush.mockResolvedValueOnce("removed").mockResolvedValueOnce("failed");
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 1,
      removed: 1,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("does not fall back to the website when one Apple device was removed and another threw", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendApplePush.mockResolvedValueOnce("removed").mockRejectedValueOnce(new Error("boom"));
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 1,
      removed: 1,
      channel: "ios",
    });
    expect(mockSendPush).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("counts a throwing Apple send as failed without falling back to the website", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mockSendApplePush.mockRejectedValue(new Error("boom: dev-1-token leaked"));
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 0,
      failed: 1,
      removed: 0,
      channel: "ios",
    });
    const logged = errorSpy.mock.calls.filter((call) => call.includes("Apple push send failed."));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(["Apple push send failed."]);
    expect(mockSendPush).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("counts sent, failed, and removed web outcomes separately with channel web", async () => {
    mockPushFindMany.mockResolvedValue([
      subscription("sub-1"),
      subscription("sub-2"),
      subscription("sub-3"),
    ]);
    mockSendPush.mockImplementation(async (target: { id: string }) => {
      if (target.id === "sub-1") {
        return "sent";
      }
      if (target.id === "sub-2") {
        return "removed";
      }
      return "failed";
    });
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 1,
      removed: 1,
      channel: "web",
    });
  });

  it("a web send that throws is a failure without losing the other counts", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPushFindMany.mockResolvedValue([subscription("sub-1"), subscription("sub-2")]);
    mockSendPush
      .mockRejectedValueOnce(new Error("boom: https://push.example/sub-1 leaked"))
      .mockResolvedValueOnce("sent");
    expect(await sendToUser("user-1", MESSAGE)).toEqual({
      sent: 1,
      failed: 1,
      removed: 0,
      channel: "web",
    });
    const logged = errorSpy.mock.calls.filter((call) =>
      call.includes("Web push send failed."),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(["Web push send failed."]);
    errorSpy.mockRestore();
  });

  it("passes an optional TTL through to whichever channel the send went out on", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockPushFindMany.mockResolvedValue([subscription("sub-1"), subscription("sub-2")]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await sendToUser("user-1", MESSAGE, OPTIONS);
    expect(mockSendApplePush).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dev-1" }),
      MESSAGE,
      OPTIONS,
    );
    expect(mockSendPush).not.toHaveBeenCalled();
    mockSendApplePush.mockReset().mockResolvedValue("removed");
    mockSendPush.mockReset().mockResolvedValue("sent");
    await sendToUser("user-1", MESSAGE, OPTIONS);
    expect(mockSendPush).toHaveBeenCalledWith(subscription("sub-1"), MESSAGE, OPTIONS);
    expect(mockSendPush).toHaveBeenCalledWith(subscription("sub-2"), MESSAGE, OPTIONS);
  });

  it("scopes the lookup to the user and loads only the fields a send needs", async () => {
    mockEnv.apns = { keyId: "ABCDEF1234" };
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await sendToUser("user-1", MESSAGE);
    expect(mockPushFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    expect(mockDeviceFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { id: true, token: true },
    });
  });
});
