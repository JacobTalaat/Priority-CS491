import "server-only";
import { sign } from "node:crypto";
import http2 from "node:http2";
import type { OutgoingHttpHeaders } from "node:http";
import { env, type ApnsConfig } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import {
  PUSH_TIMEOUT_MS,
  PUSH_TTL_SECONDS,
  type PushMessage,
  type PushOutcome,
  type PushSendOptions,
} from "@/lib/web-push";

export type AppleTarget = { id: string; token: string };

// Apple accepts provider JWTs at most 60 minutes old and throttles refreshing
// more often than every 20 minutes, so each token is reused for 50.
const PROVIDER_TOKEN_LIFETIME_MS = 50 * 60 * 1000;

// Apple asks providers to keep connections open and can throttle rapid
// connect/disconnect, so sessions sit in a pool and idle out slowly.
const SESSION_IDLE_CLOSE_MS = 5 * 60 * 1000;

type CachedProviderToken = { jwt: string; issuedAtMs: number; config: ApnsConfig };
let cachedProviderToken: CachedProviderToken | null = null;

export type ApnsTransportRequest = {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  // Test-only: plain-text h2c instead of TLS, so tests can drive the real
  // transport against a local http2.createServer. sendApplePush never sets it.
  insecure?: boolean;
};

export type ApnsTransportResponse = { status: number; body: string };

export type ApnsTransport = (request: ApnsTransportRequest) => Promise<ApnsTransportResponse>;

// One session per host, kept across sends. The entry tracks in-flight sends so
// errors can be routed to them and the socket is only unref'd when nothing is
// happening: an active send holds the event loop alive while it waits.
type PoolEntry = {
  session: http2.ClientHttp2Session;
  idleTimer: NodeJS.Timeout;
  inflight: number;
  // Reject hooks of every send currently running on this session.
  rejects: Set<(error: unknown) => void>;
};

const pool = new Map<string, PoolEntry>();

// Counted so tests can wait until an eviction is actually processed.
export function apnsSessionCountForTests(): number {
  return pool.size;
}

export function clearApnsSessionPoolForTests(): void {
  for (const [, entry] of pool) {
    clearTimeout(entry.idleTimer);
    entry.session.destroy();
    for (const reject of entry.rejects) {
      reject(new Error("Apple push session pool cleared."));
    }
    entry.rejects.clear();
  }
  pool.clear();
}

function dropEntry(key: string, entry: PoolEntry): void {
  if (pool.get(key) === entry) {
    pool.delete(key);
  }
  clearTimeout(entry.idleTimer);
  entry.session.unref();
}

function rejectAll(entry: PoolEntry, error: unknown): void {
  for (const reject of entry.rejects) {
    reject(error);
  }
  entry.rejects.clear();
}

// Idle timer: a pooled session no send used for 5 minutes is closed. Unref'd,
// like the socket: nothing here may keep the process alive on its own.
function restartIdleTimer(key: string, entry: PoolEntry): void {
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (pool.get(key) === entry) {
      entry.session.close();
    }
  }, SESSION_IDLE_CLOSE_MS);
  entry.idleTimer.unref();
}

function acquireSession(key: string): PoolEntry {
  const existing = pool.get(key);
  if (existing && !existing.session.closed && !existing.session.destroyed) {
    existing.inflight += 1;
    existing.session.ref();
    restartIdleTimer(key, existing);
    return existing;
  }
  if (existing) {
    // Torn down by an earlier error or close; drop the stale record first.
    dropEntry(key, existing);
  }
  const session = http2.connect(key);
  const entry: PoolEntry = {
    session,
    idleTimer: setTimeout(() => {}, 0),
    inflight: 1,
    rejects: new Set(),
  };
  // A send is already using this session: hold the loop while it waits. The
  // unref in releaseSession puts the socket back to idle-never-keeps-the-
  // process-alive once nothing is in flight.
  session.ref();
  restartIdleTimer(key, entry);
  const evict = (error: unknown, destroy: boolean) => {
    dropEntry(key, entry);
    if (error !== undefined) {
      // Sends on a dead session cannot succeed; settle them now. Settled
      // sends ignore this through their own guards.
      rejectAll(entry, error);
    }
    if (destroy) {
      session.destroy();
    }
  };
  session.on("goaway", () => {
    // The server told us it will not take new streams; the next send
    // reconnects. The evicted session is destroyed outright rather than
    // closed gracefully — a graceful close waits on the server, which would
    // deadlock a server that is closing at the same time.
    evict(undefined, true);
  });
  session.on("error", (error) => {
    evict(error, true);
  });
  session.on("close", () => {
    evict(undefined, false);
  });
  pool.set(key, entry);
  return entry;
}

// Bookkeeping when one send finishes on a pooled session: once nothing is in
// flight the socket goes back to unref'd so an idle pool never holds the loop.
function releaseSession(key: string, entry: PoolEntry): void {
  if (pool.get(key) !== entry) {
    return;
  }
  entry.inflight = Math.max(0, entry.inflight - 1);
  restartIdleTimer(key, entry);
  if (entry.inflight === 0) {
    entry.session.unref();
  }
}

let transport: ApnsTransport = sendOverHttp2;

export function setApnsTransportForTests(next: ApnsTransport | null): void {
  transport = next ?? sendOverHttp2;
}

export function resetApnsProviderTokenForTests(): void {
  cachedProviderToken = null;
}

function apnsHost(environment: ApnsConfig["environment"]): string {
  return environment === "production" ? "api.push.apple.com" : "api.sandbox.push.apple.com";
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function makeProviderJwt(config: ApnsConfig, nowMs: number): { jwt: string; issuedAtMs: number } {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const issuedAtSeconds = Math.floor(nowMs / 1000);
  const claims = base64url(JSON.stringify({ iss: config.teamId, iat: issuedAtSeconds }));
  const signingInput = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: config.privateKeyPem,
    // Apple wants the raw r||s encoding, not the DER one crypto.sign defaults to.
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return { jwt: `${signingInput}.${signature}`, issuedAtMs: issuedAtSeconds * 1000 };
}

function sameConfig(a: ApnsConfig, b: ApnsConfig): boolean {
  return (
    a.keyId === b.keyId &&
    a.teamId === b.teamId &&
    a.privateKeyPem === b.privateKeyPem &&
    a.bundleId === b.bundleId &&
    a.environment === b.environment
  );
}

function getProviderJwt(config: ApnsConfig, nowMs: number): string {
  if (
    cachedProviderToken &&
    sameConfig(cachedProviderToken.config, config) &&
    nowMs - cachedProviderToken.issuedAtMs < PROVIDER_TOKEN_LIFETIME_MS
  ) {
    return cachedProviderToken.jwt;
  }
  const { jwt, issuedAtMs } = makeProviderJwt(config, nowMs);
  cachedProviderToken = { jwt, issuedAtMs, config: { ...config } };
  return jwt;
}

function reasonFrom(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === "string" ? parsed.reason : undefined;
  } catch {
    return undefined;
  }
}

// The real transport: one stream per send over the pooled session. Never
// tears the session down for a single slow stream — the timeout cancels only
// that stream — so a stalled Apple response cannot cost the next send a
// reconnect. Exported for transport-level tests; treat the `insecure` flag in
// the request as test-only.
export function sendOverHttp2(request: ApnsTransportRequest): Promise<ApnsTransportResponse> {
  return new Promise<ApnsTransportResponse>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let stream: http2.ClientHttp2Stream | null = null;
    let entry: PoolEntry | null = null;
    const key = `${request.insecure ? "http" : "https"}://${request.host}`;

    const rejectFromSession = (error: unknown) => fail(error);

    // Checks the guard first, so a late event after settling re-enters nothing:
    // no second rejection, no double cleanup.
    const settle = (finish: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      if (entry) {
        entry.rejects.delete(rejectFromSession);
        releaseSession(key, entry);
      }
      if (timer) {
        clearTimeout(timer);
      }
      finish();
    };

    const fail = (error: unknown) => settle(() => reject(error));
    const succeed = (response: ApnsTransportResponse) => settle(() => resolve(response));

    try {
      entry = acquireSession(key);
      entry.rejects.add(rejectFromSession);
    } catch (error) {
      // connect() itself failing is as bad as any transport failure.
      fail(error);
      return;
    }
    try {
      stream = entry.session.request({
        ":method": "POST",
        ...request.headers,
        ":path": request.path,
      } as OutgoingHttpHeaders);
    } catch (error) {
      // Request construction (a torn-down session, for instance) fails the
      // send through the same path; the session's own listeners handle cleanup.
      fail(error);
      return;
    }
    timer = setTimeout(() => {
      stream?.close(http2.constants.NGHTTP2_CANCEL);
      fail(new Error("Apple push timed out."));
    }, request.timeoutMs);
    stream.setEncoding("utf8");
    let status = 0;
    let body = "";
    stream.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"] ?? 0);
    });
    stream.on("data", (chunk) => {
      body += chunk;
    });
    stream.on("error", fail);
    stream.on("end", () => succeed({ status, body }));
    stream.end(request.body);
  });
}

// Only a 410, or a 400 that names the token or the topic, means the device row
// can never succeed again; everything else is transient trouble the next send
// may survive, so the row stays and the outcome is "failed".
async function handleResponse(
  response: ApnsTransportResponse,
  target: AppleTarget,
  usedJwt: string,
): Promise<PushOutcome> {
  const reason = reasonFrom(response.body);
  if (response.status === 200) {
    return "sent";
  }
  if (
    response.status === 410 ||
    (response.status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"))
  ) {
    await prisma.deviceToken.deleteMany({ where: { id: target.id, token: target.token } });
    return "removed";
  }
  if (response.status === 403 && (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken")) {
    // Only drop the cache while it still names the token this request signed
    // with: a fresher send may already have minted a new one in the meantime,
    // and throwing that one away would force a needless re-sign.
    if (cachedProviderToken?.jwt === usedJwt) {
      cachedProviderToken = null;
    }
  }
  return "failed";
}

export async function sendApplePush(
  target: AppleTarget,
  message: PushMessage,
  options?: PushSendOptions,
): Promise<PushOutcome> {
  // Apple reads 0 as "deliver now or drop it"; a negative or fractional ttl is
  // garbage and falls back to the default instead of a weird header.
  const rawTtl = options?.ttlSeconds;
  const ttlSeconds =
    typeof rawTtl === "number" && Number.isInteger(rawTtl) && rawTtl >= 0
      ? rawTtl
      : PUSH_TTL_SECONDS;
  try {
    const config = env.apns;
    if (!config) {
      console.error("Apple push is not configured.");
      return "failed";
    }
    const nowMs = Date.now();
    const jwt = getProviderJwt(config, nowMs);
    const response = await transport({
      host: apnsHost(config.environment),
      path: `/3/device/${target.token}`,
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": config.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        // Apple reads a literal 0 as "deliver now or drop it"; any other ttl
        // is an expiry that many seconds past sending.
        "apns-expiration":
          ttlSeconds === 0 ? "0" : String(Math.floor(nowMs / 1000) + ttlSeconds),
      },
      body: JSON.stringify({
        aps: { alert: { title: message.title, body: message.body }, sound: "default" },
        url: message.url,
      }),
      timeoutMs: PUSH_TIMEOUT_MS,
    });
    return await handleResponse(response, target, jwt);
  } catch (error) {
    // Transport trouble can echo request details, so the log stays one fixed
    // line that never carries the token, the signed JWT, or the key. Database
    // trouble inside the removal must not escalate past this helper either.
    console.error("Apple push send failed.");
    void error;
    return "failed";
  }
}
