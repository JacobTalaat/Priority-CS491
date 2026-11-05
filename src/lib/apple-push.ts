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

type CachedProviderToken = { jwt: string; issuedAtMs: number; config: ApnsConfig };
let cachedProviderToken: CachedProviderToken | null = null;

export type ApnsTransportRequest = {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};

export type ApnsTransportResponse = { status: number; body: string };

export type ApnsTransport = (request: ApnsTransportRequest) => Promise<ApnsTransportResponse>;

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

function sendOverHttp2(request: ApnsTransportRequest): Promise<ApnsTransportResponse> {
  return new Promise<ApnsTransportResponse>((resolve, reject) => {
    let settled = false;
    const settle = (handler: () => void) => {
      clearTimeout(timer);
      session.close();
      if (settled) {
        return;
      }
      settled = true;
      handler();
    };
    const fail = (error: unknown) => settle(() => reject(error));
    const succeed = (response: ApnsTransportResponse) => settle(() => resolve(response));
    const session = http2.connect(`https://${request.host}`);
    // Apple can stall instead of erroring; dropping the session keeps a hung
    // send bounded the same way the web push timeout does.
    const timer = setTimeout(() => fail(new Error("Apple push timed out.")), request.timeoutMs);
    session.on("error", fail);
    const stream = session.request({
      ":method": "POST",
      ...request.headers,
      ":path": request.path,
    } as OutgoingHttpHeaders);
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
    // The signing token itself died; drop it so the next send mints a fresh one.
    cachedProviderToken = null;
  }
  return "failed";
}

export async function sendApplePush(
  target: AppleTarget,
  message: PushMessage,
  options?: PushSendOptions,
): Promise<PushOutcome> {
  const ttlSeconds = options?.ttlSeconds ?? PUSH_TTL_SECONDS;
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
        "apns-expiration": String(Math.floor(nowMs / 1000) + ttlSeconds),
      },
      body: JSON.stringify({
        aps: { alert: { title: message.title, body: message.body }, sound: "default" },
        url: message.url,
      }),
      timeoutMs: PUSH_TIMEOUT_MS,
    });
    return await handleResponse(response, target);
  } catch (error) {
    // Transport trouble can echo request details, so the log stays one fixed
    // line that never carries the token, the signed JWT, or the key. Database
    // trouble inside the removal must not escalate past this helper either.
    console.error("Apple push send failed.");
    void error;
    return "failed";
  }
}
