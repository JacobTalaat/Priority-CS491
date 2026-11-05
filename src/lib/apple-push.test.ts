import { createPublicKey, verify } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { PRIVATE_PEM, PUBLIC_PEM } = await vi.hoisted(async () => {
  const crypto = await import("node:crypto");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "sec1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { PRIVATE_PEM: privateKey, PUBLIC_PEM: publicKey };
});

const { mockDeviceDeleteMany, mockTransport, envMock } = vi.hoisted(() => ({
  mockDeviceDeleteMany: vi.fn(),
  mockTransport: vi.fn(),
  envMock: { apns: null as unknown },
}));

vi.mock("@/lib/env", () => ({
  env: envMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    deviceToken: { deleteMany: mockDeviceDeleteMany },
  },
}));

import {
  resetApnsProviderTokenForTests,
  sendApplePush,
  setApnsTransportForTests,
  type ApnsTransportRequest,
} from "./apple-push";
import { PUSH_TTL_SECONDS } from "./web-push";

const APNS_CONFIG = {
  keyId: "KEY1234567",
  teamId: "TEAM123456",
  privateKeyPem: PRIVATE_PEM,
  bundleId: "edu.priority.app",
  environment: "sandbox" as const,
};

const TOKEN = "a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8";
const TARGET = { id: "dev-1", token: TOKEN };
const MESSAGE = { title: "Tonight", body: "Start with Lab (CS 341).", url: "/today" };

function decodePart(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString());
}

function sentRequest(): ApnsTransportRequest {
  expect(mockTransport).toHaveBeenCalled();
  return (mockTransport.mock.lastCall as [ApnsTransportRequest])[0];
}

function sentJwt(): string {
  const headers = sentRequest().headers;
  return headers.authorization.replace(/^bearer /, "");
}

function respond(status: number, body = "") {
  mockTransport.mockReset().mockResolvedValue({ status, body });
}

describe("sendApplePush", () => {
  beforeEach(() => {
    envMock.apns = APNS_CONFIG;
    resetApnsProviderTokenForTests();
    mockDeviceDeleteMany.mockReset().mockResolvedValue({ count: 1 });
    mockTransport.mockReset().mockResolvedValue({ status: 200, body: "" });
    setApnsTransportForTests(mockTransport);
  });

  afterEach(() => {
    setApnsTransportForTests(null);
    vi.useRealTimers();
  });

  it("signs the provider JWT with the APNs key and puts kid in the header and iss/iat in the claims", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const [headerPart, claimsPart, signaturePart] = sentJwt().split(".");
    expect(decodePart(headerPart)).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(decodePart(claimsPart)).toEqual({ iss: "TEAM123456", iat: Math.floor(T0 / 1000) });
    const verified = verify(
      "sha256",
      Buffer.from(`${headerPart}.${claimsPart}`),
      { key: createPublicKey(PUBLIC_PEM), dsaEncoding: "ieee-p1363" },
      Buffer.from(signaturePart, "base64url"),
    );
    expect(verified).toBe(true);
  });

  it("reuses the JWT for 50 minutes and mints a new one after", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const first = sentJwt();
    vi.setSystemTime(T0 + 49 * 60 * 1000);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(sentJwt()).toBe(first);
    vi.setSystemTime(T0 + 51 * 60 * 1000);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    const renewed = sentJwt();
    expect(renewed).not.toBe(first);
    expect(JSON.parse(Buffer.from(renewed.split(".")[1], "base64url").toString()).iat).toBe(
      Math.floor((T0 + 51 * 60 * 1000) / 1000),
    );
  });

  it("targets the sandbox host by default and the production host when asked", async () => {
    await sendApplePush(TARGET, MESSAGE);
    expect(sentRequest().host).toBe("api.sandbox.push.apple.com");
    envMock.apns = { ...APNS_CONFIG, environment: "production" };
    resetApnsProviderTokenForTests();
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(sentRequest().host).toBe("api.push.apple.com");
  });

  it("posts to /3/device/<token> with the APNs headers and the JSON payload", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const request = sentRequest();
    expect(request.path).toBe(`/3/device/${TOKEN}`);
    expect(request.headers.authorization).toMatch(/^bearer /);
    expect(request.headers["apns-topic"]).toBe("edu.priority.app");
    expect(request.headers["apns-push-type"]).toBe("alert");
    expect(request.headers["apns-priority"]).toBe("10");
    expect(request.headers["apns-expiration"]).toBe(String(Math.floor(T0 / 1000) + PUSH_TTL_SECONDS));
    expect(JSON.parse(request.body)).toEqual({
      aps: { alert: { title: MESSAGE.title, body: MESSAGE.body }, sound: "default" },
      url: MESSAGE.url,
    });
    expect(request.timeoutMs).toBe(10000);
  });

  it("uses the caller's TTL for apns-expiration when one is given", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE, { ttlSeconds: 7200 });
    expect(sentRequest().headers["apns-expiration"]).toBe(String(Math.floor(T0 / 1000) + 7200));
  });

  it("counts a 200 as sent and touches nothing in the database", async () => {
    respond(200);
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("sent");
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
  });

  it("removes the device row on a 410", async () => {
    respond(410);
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("removed");
    expect(mockDeviceDeleteMany).toHaveBeenCalledWith({
      where: { id: "dev-1", token: TOKEN },
    });
  });

  it("removes the device row on a 400 naming the token or the topic", async () => {
    for (const reason of ["BadDeviceToken", "DeviceTokenNotForTopic"]) {
      mockDeviceDeleteMany.mockClear();
      respond(400, JSON.stringify({ reason }));
      expect(await sendApplePush(TARGET, MESSAGE)).toBe("removed");
      expect(mockDeviceDeleteMany).toHaveBeenCalledWith({
        where: { id: "dev-1", token: TOKEN },
      });
    }
  });

  it("a 400 with any other reason fails and leaves the row", async () => {
    respond(400, JSON.stringify({ reason: "PayloadTooLarge" }));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
  });

  it("an expired provider JWT fails and drops the cached token", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const first = sentJwt();
    respond(403, JSON.stringify({ reason: "ExpiredProviderToken" }));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
    // The very next send mints a brand-new JWT while still inside the
    // 50-minute window, then reuses it like any other token.
    respond(200);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("sent");
    const refreshed = sentJwt();
    expect(refreshed).not.toBe(first);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(sentJwt()).toBe(refreshed);
  });

  it("an invalid provider JWT fails and drops the cached token too", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const first = sentJwt();
    respond(403, JSON.stringify({ reason: "InvalidProviderToken" }));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
    respond(200);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(sentJwt()).not.toBe(first);
  });

  it("a 403 with another reason fails but keeps the cached token", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    const first = sentJwt();
    respond(403, JSON.stringify({ reason: "Forbiden" }));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    respond(200);
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE);
    expect(sentJwt()).toBe(first);
  });

  it("counts other statuses as failures and leaves the row", async () => {
    for (const status of [400, 403, 404, 429, 500, 503]) {
      respond(status, JSON.stringify({ reason: "SomethingElse" }));
      const outcome = await sendApplePush(TARGET, MESSAGE);
      expect(outcome).toBe("failed");
      expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
    }
  });

  it("a transport timeout counts as a failure and leaves the row", async () => {
    respond(0, "");
    mockTransport.mockReset().mockRejectedValue(new Error("Apple push timed out."));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
  });

  it("without Apple settings it fails without touching the network", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    envMock.apns = null;
    const outcome = await sendApplePush(TARGET, MESSAGE);
    expect(outcome).toBe("failed");
    expect(mockTransport).not.toHaveBeenCalled();
    expect(mockDeviceDeleteMany).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join("\n")).toBe("Apple push is not configured.");
    errorSpy.mockRestore();
  });

  it("never throws and never logs the token, the JWT, or the key", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    respond(403, JSON.stringify({ reason: "ExpiredProviderToken" }));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    mockTransport.mockRejectedValue(new Error("HTTP/2 protocol error with h2 details"));
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    mockDeviceDeleteMany.mockRejectedValueOnce(new Error("db down: drop table"));
    respond(410);
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    const logged = errorSpy.mock.calls.flat().join("\n");
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("KEY1234567");
    expect(logged).not.toContain("BEGIN");
    expect(logged).not.toContain("db down: drop table");
    errorSpy.mockRestore();
  });
});
