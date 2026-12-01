import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPushFindMany, mockDeviceFindMany, mockSendPush, mockSendApplePush } = vi.hoisted(() => ({
  mockPushFindMany: vi.fn(),
  mockDeviceFindMany: vi.fn(),
  mockSendPush: vi.fn(),
  mockSendApplePush: vi.fn(),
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
    mockPushFindMany.mockReset().mockResolvedValue([]);
    mockDeviceFindMany.mockReset().mockResolvedValue([]);
    mockSendPush.mockReset().mockResolvedValue("sent");
    mockSendApplePush.mockReset().mockResolvedValue("sent");
  });

  it("sends to every saved subscription of the user and returns all zeros when there are none", async () => {
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 0, failed: 0, removed: 0 });
    expect(mockSendPush).not.toHaveBeenCalled();
    expect(mockSendApplePush).not.toHaveBeenCalled();
    const subs = [subscription("sub-1"), subscription("sub-2"), subscription("sub-3")];
    mockPushFindMany.mockResolvedValue(subs);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 3, failed: 0, removed: 0 });
    for (const sub of subs) {
      expect(mockSendPush).toHaveBeenCalledWith(sub, MESSAGE, ...([] as unknown[]));
    }
    expect(mockSendPush.mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual([
      "sub-1",
      "sub-2",
      "sub-3",
    ]);
  });

  it("sends to every registered device token through Apple push", async () => {
    const devices = [device("dev-1"), device("dev-2")];
    mockDeviceFindMany.mockResolvedValue(devices);
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 2, failed: 0, removed: 0 });
    for (const dev of devices) {
      expect(mockSendApplePush).toHaveBeenCalledWith({ id: dev.id, token: dev.token }, MESSAGE, ...([] as unknown[]));
    }
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("passes an optional TTL through to every send", async () => {
    const subs = [subscription("sub-1"), subscription("sub-2")];
    mockPushFindMany.mockResolvedValue(subs);
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    await sendToUser("user-1", MESSAGE, OPTIONS);
    for (const sub of subs) {
      expect(mockSendPush).toHaveBeenCalledWith(sub, MESSAGE, OPTIONS);
    }
    expect(mockSendApplePush).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dev-1" }),
      MESSAGE,
      OPTIONS,
    );
  });

  it("scopes the lookup to the user and loads only the fields a send needs", async () => {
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

  it("counts sent, failed, and removed outcomes across both channels separately", async () => {
    mockPushFindMany.mockResolvedValue([
      subscription("sub-1"),
      subscription("sub-2"),
      subscription("sub-3"),
    ]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1"), device("dev-2")]);
    mockSendPush.mockImplementation(async (target: { id: string }) => {
      if (target.id === "sub-1") {
        return "sent";
      }
      if (target.id === "sub-2") {
        return "removed";
      }
      return "failed";
    });
    mockSendApplePush
      .mockResolvedValueOnce("failed")
      .mockResolvedValueOnce("removed");
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 1, failed: 2, removed: 2 });
  });

  it("a web send that throws is a failure without losing the other counts", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPushFindMany.mockResolvedValue([subscription("sub-1"), subscription("sub-2")]);
    mockSendPush
      .mockRejectedValueOnce(new Error("boom: https://push.example/sub-1 leaked"))
      .mockResolvedValueOnce("sent");
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 1, failed: 1, removed: 0 });
    const logged = errorSpy.mock.calls.filter((call) =>
      call.includes("Web push send failed."),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(["Web push send failed."]);
    errorSpy.mockRestore();
  });

  it("an Apple send that throws is a failure without losing the web counts", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPushFindMany.mockResolvedValue([subscription("sub-1")]);
    mockDeviceFindMany.mockResolvedValue([device("dev-1")]);
    mockSendPush.mockResolvedValue("removed");
    mockSendApplePush.mockRejectedValue(new Error("boom: dev-1-token leaked"));
    expect(await sendToUser("user-1", MESSAGE)).toEqual({ sent: 0, failed: 1, removed: 1 });
    const logged = errorSpy.mock.calls.filter((call) =>
      call.includes("Apple push send failed."),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(["Apple push send failed."]);
    errorSpy.mockRestore();
  });
});
