import { createPublicKey, verify } from "node:crypto";
import http2, { constants as h2Constants, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import type { IncomingHttpHeaders } from "node:http";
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
  apnsSessionCountForTests,
  clearApnsSessionPoolForTests,
  resetApnsProviderTokenForTests,
  sendApplePush,
  sendOverHttp2,
  setApnsTransportForTests,
  type ApnsTransportRequest,
  type ApnsTransportResponse,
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

function jwtOf(index: number): string {
  const call = mockTransport.mock.calls[index][0] as ApnsTransportRequest;
  return call.headers.authorization.replace(/^bearer /, "");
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

  it("sends apns-expiration 0 for ttlSeconds 0: deliver now or drop", async () => {
    await sendApplePush(TARGET, MESSAGE, { ttlSeconds: 0 });
    expect(sentRequest().headers["apns-expiration"]).toBe("0");
  });

  it("falls back to the default TTL for a negative or fractional TTL", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE, { ttlSeconds: -5 });
    expect(sentRequest().headers["apns-expiration"]).toBe(String(Math.floor(T0 / 1000) + PUSH_TTL_SECONDS));
    mockTransport.mockClear();
    await sendApplePush(TARGET, MESSAGE, { ttlSeconds: 1.5 });
    expect(sentRequest().headers["apns-expiration"]).toBe(String(Math.floor(T0 / 1000) + PUSH_TTL_SECONDS));
  });

  it("a stale JWT answered 403 does not drop a cache a newer send already minted", async () => {
    vi.useFakeTimers();
    const T0 = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(T0);
    await sendApplePush(TARGET, MESSAGE);
    // Send A rides a manually resolved transport and hangs; its JWT is
    // whatever the cache held when it left (jwt1).
    let releaseStale: (response: ApnsTransportResponse) => void = () => {};
    mockTransport.mockImplementationOnce(
      () =>
        new Promise<ApnsTransportResponse>((resolve) => {
          releaseStale = resolve;
        }),
    );
    const staleSend = sendApplePush(TARGET, MESSAGE);
    const staleJwt = jwtOf(mockTransport.mock.calls.length - 1);
    // A newer send runs and mints a fresh token (the 50-minute window passed).
    vi.setSystemTime(T0 + 51 * 60 * 1000);
    respond(200);
    await sendApplePush(TARGET, MESSAGE);
    const newerJwt = sentJwt();
    expect(newerJwt).not.toBe(staleJwt);
    // NOW the hanging send answers 403: its JWT is long out of the cache, so
    // the newer token must survive untouched.
    respond(200);
    mockTransport.mockClear();
    releaseStale({ status: 403, body: JSON.stringify({ reason: "ExpiredProviderToken" }) });
    expect(await staleSend).toBe("failed");
    await sendApplePush(TARGET, MESSAGE);
    expect(sentJwt()).toBe(newerJwt);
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

  it("never throws and never logs the token, the actual JWT, or the key", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // One successful send to hold the exact JWT this target produced.
    respond(200);
    await sendApplePush(TARGET, MESSAGE);
    const jwt = sentJwt();
    expect(jwt).toMatch(/^eyJ/);
    mockTransport.mockRejectedValue(
      new Error(`h2 stream error carrying ${jwt} for ${TOKEN} and BEGIN PRIVATE KEY material`),
    );
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    mockDeviceDeleteMany.mockRejectedValueOnce(new Error("db down: drop table"));
    respond(410);
    expect(await sendApplePush(TARGET, MESSAGE)).toBe("failed");
    const logged = errorSpy.mock.calls.flat().join("\n");
    expect(logged).not.toContain(jwt);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("BEGIN");
    expect(logged).not.toContain("db down: drop table");
    errorSpy.mockRestore();
  });
});

describe("sendOverHttp2 transport (h2c against a local server)", () => {
  const DELIVERY_PATH = `/3/device/${TOKEN}`;
  const STALL_PATH = `/3/device/${"f".repeat(63)}`;
  const BODY = JSON.stringify({
    aps: { alert: { title: "Tonight", body: "Start with Lab (CS 341).", sound: "default" }, url: "/today" },
  });

  type Tracker = { sessions: number; cancelCode: number | null };

  // Plain h2c instead of TLS: node:crypto generates keys but not X.509
  // certificates, so a self-signed cert would need an external tool. The only
  // difference for the transport under test is the connect scheme.
  async function startApnsServer(
    onStream: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders, tracker: Tracker) => void,
  ): Promise<{ port: number; tracker: Tracker; stop: () => Promise<void> }> {
    const tracker: Tracker = { sessions: 0, cancelCode: null };
    // Tracked by hand: this Node version's Http2Server types advertise
    // `sessions`, but it is undefined at runtime.
    const serverSessions = new Set<http2.ServerHttp2Session>();
    const server = http2.createServer();
    server.on("session", (session) => {
      tracker.sessions += 1;
      serverSessions.add(session);
      session.on("close", () => serverSessions.delete(session));
    });
    server.on("stream", (stream, headers) => {
      onStream(stream, headers, tracker);
    });
    const port = await new Promise<number>((ok, bad) => {
      server.once("error", bad);
      server.listen(0, () => ok((server.address() as AddressInfo).port));
    });
    const stop = () =>
      new Promise<void>((ok) => {
        // Destroy the pooled client sessions first, then the server side:
        // server.close() waits for every attach and would otherwise hang.
        clearApnsSessionPoolForTests();
        for (const serverSession of serverSessions) {
          serverSession.destroy();
        }
        server.close(() => ok());
      });
    return { port, tracker, stop };
  }

  // Same construction sendApplePush uses, so the wire sees the real request.
  function buildApnsRequest(port: number, path: string, timeoutMs: number): ApnsTransportRequest {
    return {
      host: `127.0.0.1:${port}`,
      path,
      headers: {
        authorization: "bearer jwt-over-the-wire",
        "apns-topic": "edu.priority.app",
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": "1893456000",
      },
      body: BODY,
      timeoutMs,
      insecure: true,
    };
  }

  function echoApnsRequest(stream: ServerHttp2Stream, headers: IncomingHttpHeaders): void {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      stream.respond({ ":status": 200, "content-type": "application/json" });
      stream.end(
        JSON.stringify({
          method: headers[":method"],
          path: headers[":path"],
          authorization: headers.authorization,
          topic: headers["apns-topic"],
          pushType: headers["apns-push-type"],
          priority: headers["apns-priority"],
          expiration: headers["apns-expiration"],
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
  }

  afterEach(() => {
    clearApnsSessionPoolForTests();
  });

  it("delivers the exact request the sender builds and reports the response", async () => {
    const { port, stop } = await startApnsServer(echoApnsRequest);
    try {
      const response = await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000));
      expect(response.status).toBe(200);
      const seen = JSON.parse(response.body);
      expect(seen.method).toBe("POST");
      expect(seen.path).toBe(DELIVERY_PATH);
      expect(seen.authorization).toBe("bearer jwt-over-the-wire");
      expect(seen.topic).toBe("edu.priority.app");
      expect(seen.pushType).toBe("alert");
      expect(seen.priority).toBe("10");
      expect(JSON.parse(seen.body)).toEqual(JSON.parse(BODY));
    } finally {
      await stop();
    }
  });

  it("two sends reuse one pooled session", async () => {
    const { port, stop, tracker } = await startApnsServer(echoApnsRequest);
    try {
      expect((await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000))).status).toBe(200);
      expect((await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000))).status).toBe(200);
      expect(tracker.sessions).toBe(1);
    } finally {
      await stop();
    }
  });

  it("a stalled response is cancelled as a single stream and the next send reuses the session", async () => {
    const { port, stop, tracker } = await startApnsServer((stream, headers, tracker) => {
      if (headers[":path"] === STALL_PATH) {
        // Never answers; the client must cancel just this stream.
        stream.on("close", () => {
          tracker.cancelCode = stream.rstCode;
        });
        return;
      }
      echoApnsRequest(stream, headers);
    });
    try {
      await expect(
        sendOverHttp2(buildApnsRequest(port, STALL_PATH, 300)),
      ).rejects.toThrow("Apple push timed out.");
      await vi.waitFor(() => expect(tracker.cancelCode).toBe(h2Constants.NGHTTP2_CANCEL));
      // But zero sends after the stall must still succeed, on the same session.
      expect((await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000))).status).toBe(200);
      expect(tracker.sessions).toBe(1);
    } finally {
      await stop();
    }
  });

  it("a server GOAWAY evicts the pooled session and the next send reconnects", async () => {
    let goawaySent = false;
    const { port, stop, tracker } = await startApnsServer((stream, headers) => {
      // Captured before the stream is torn down: at 'close' the session link
      // is already detached from the stream.
      const serverSession = stream.session;
      echoApnsRequest(stream, headers);
      // Only once the first stream is fully closed does the server announce
      // the GOAWAY — the response bytes are on the wire before it.
      stream.on("close", () => {
        if (goawaySent || !serverSession) {
          return;
        }
        goawaySent = true;
        (serverSession as http2.ServerHttp2Session).goaway(
          http2.constants.NGHTTP2_NO_ERROR,
        );
      });
    });
    try {
      expect((await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000))).status).toBe(200);
      // Wait for the client to actually process the eviction before resending.
      await vi.waitFor(() => expect(apnsSessionCountForTests()).toBe(0));
      expect((await sendOverHttp2(buildApnsRequest(port, DELIVERY_PATH, 5000))).status).toBe(200);
      expect(tracker.sessions).toBe(2);
    } finally {
      await stop();
    }
  });
});
