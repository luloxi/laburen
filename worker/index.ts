/**
 * Laburen Worker: login (Google or Genki's lulox_sso cookie), the fleet snapshot the box
 * sync uploads, and change requests sent to a Grok Bot webhook routine.
 */
import type { Pending, Snapshot, State } from "../src/types.ts";
import { parseAction, parseSnapshot, reconcile, sameString, signature } from "./logic.ts";
import { ipKey } from "./logic.ts";
import {
  authOf,
  csrfOk,
  isAllowed,
  sessionClearCookie,
  sessionSetCookie,
  signSession,
  unb64url,
} from "./auth.ts";

export type Env = {
  ASSETS: Fetcher;
  KV: KVNamespace;
  RL: RateLimit;
  LOGIN_RL: RateLimit;
  GOOGLE_CLIENT_ID: string;
  ALLOWED_EMAILS: string;
  SESSION_SECRET?: string;
  LULOX_SSO_SECRET?: string;
  SYNC_TOKEN?: string;
  WEBHOOK_URL?: string;
  WEBHOOK_KEY?: string;
};

const enc = new TextEncoder();

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (error: string, status = 400) => json({ ok: false, error }, status);

const bearer = (req: Request) => (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");

function syncAuth(req: Request, env: Env): boolean {
  const token = bearer(req);
  return !!env.SYNC_TOKEN && !!token && sameString(token, env.SYNC_TOKEN);
}

// Google ID token, verified locally against Google's JWKS (RS256; aud, iss, exp, email_verified).
let jwks: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null;
export async function verifyGoogle(token: string, aud: string): Promise<string | null> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return null;
  try {
    const head = JSON.parse(new TextDecoder().decode(unb64url(h)));
    const claims = JSON.parse(new TextDecoder().decode(unb64url(p)));
    if (head.alg !== "RS256") return null;
    if (!jwks || Date.now() - jwks.at > 3600_000) jwks = { at: Date.now(), keys: ((await (await fetch("https://www.googleapis.com/oauth2/v3/certs")).json()) as { keys: [] }).keys };
    const jwk = jwks.keys.find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64url(s), enc.encode(`${h}.${p}`));
    const iss = ["accounts.google.com", "https://accounts.google.com"].includes(claims.iss);
    if (!ok || !iss || claims.aud !== aud || !(claims.exp > Date.now() / 1000) || claims.email_verified !== true) return null;
    return String(claims.email).toLowerCase();
  } catch {
    return null;
  }
}

const getSnap = (env: Env) => env.KV.get<Snapshot>("snapshot", "json");
const getPending = async (env: Env) => (await env.KV.get<Pending[]>("pending", "json")) ?? [];

export async function sendWebhook(env: Env, body: Record<string, unknown>): Promise<{ ok: boolean; status: number }> {
  if (!env.WEBHOOK_URL || !env.WEBHOOK_KEY) return { ok: false, status: 0 };
  const raw = JSON.stringify(body);
  const res = await fetch(env.WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.WEBHOOK_KEY}`,
      "x-automation-key": env.WEBHOOK_KEY,
      "x-laburen-signature": await signature(env.WEBHOOK_KEY, raw, Date.now()),
    },
    body: raw,
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  return { ok: !!res?.ok, status: res?.status ?? 0 };
}

export async function api(req: Request, env: Env, url = new URL(req.url)): Promise<Response> {
  const path = url.pathname;
  const ip = ipKey(req.headers.get("cf-connecting-ip"));
  const mutating = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";

  // The box uploads the fleet mirror here (bearer token, not a user session).
  if (path === "/api/sync" && req.method === "POST") {
    if (!syncAuth(req, env)) return fail("unauthorized", 401);
    if (Number(req.headers.get("content-length") ?? 0) > 3_000_000) return fail("too large", 413);
    const snap = parseSnapshot(await req.json().catch(() => null), Date.now());
    if (typeof snap === "string") return fail(`invalid: ${snap}`);
    const before = await getPending(env);
    const pending = reconcile(before, snap, Date.now());
    await env.KV.put("snapshot", JSON.stringify(snap));
    if (pending.length !== before.length) await env.KV.put("pending", JSON.stringify(pending));
    return json({ ok: true, bots: snap.bots.length, routines: snap.routines.length, resolved: before.length - pending.length });
  }

  // Token-gated ping used to confirm the production Worker can reach the webhook.
  if (path === "/api/webhook-ping" && req.method === "POST") {
    if (!syncAuth(req, env)) return fail("unauthorized", 401);
    if (!env.WEBHOOK_URL || !env.WEBHOOK_KEY) return fail("webhook", 503);
    const sent = await sendWebhook(env, { action: "ping", source: "laburen", requestedAt: new Date().toISOString() });
    return json({ ok: sent.ok, status: sent.status }, sent.ok ? 200 : 502);
  }

  const { success } = await (path === "/api/login" ? env.LOGIN_RL : env.RL).limit({ key: ip });
  if (!success) return fail("rate", 429);

  if (path === "/api/config" && req.method === "GET") return json({ google: env.GOOGLE_CLIENT_ID });

  if (mutating && !csrfOk(req)) return fail("csrf", 403);

  if (path === "/api/login" && req.method === "POST") {
    if (!env.SESSION_SECRET) return fail("not configured", 503);
    const { credential } = ((await req.json().catch(() => ({}))) ?? {}) as { credential?: string };
    const email = typeof credential === "string" ? await verifyGoogle(credential, env.GOOGLE_CLIENT_ID) : null;
    if (!email) return fail("unauthorized", 401);
    if (!isAllowed(env.ALLOWED_EMAILS, email)) return fail("forbidden", 403);
    return json({ ok: true, email }, 200, { "set-cookie": sessionSetCookie(await signSession(email, env.SESSION_SECRET)) });
  }

  if (path === "/api/logout" && req.method === "POST") return json({ ok: true }, 200, { "set-cookie": sessionClearCookie() });

  const auth = await authOf(req.headers.get("cookie"), env);
  if (auth.status === "anon") return fail("unauthorized", 401);
  if (auth.status === "forbidden") return fail("forbidden", 403);
  const email = auth.email;

  if (path === "/api/state" && req.method === "GET") {
    const state: State = { snapshot: await getSnap(env), pending: await getPending(env), webhook: !!(env.WEBHOOK_URL && env.WEBHOOK_KEY), email };
    return json(state);
  }

  if (path === "/api/action" && req.method === "POST") {
    if (!env.WEBHOOK_URL || !env.WEBHOOK_KEY) return fail("webhook", 503);
    const input = parseAction(await req.json().catch(() => null), await getSnap(env));
    if (typeof input === "string") return fail(`invalid: ${input}`);
    const p: Pending = { id: crypto.randomUUID(), ...input, at: Date.now() };
    const sent = await sendWebhook(env, { requestId: p.id, agentId: p.agentId, routineSlug: p.routineSlug, action: p.action, ...(p.prompt !== undefined ? { prompt: p.prompt } : {}), requestedAt: new Date(p.at).toISOString(), requestedBy: email, source: "laburen" });
    if (!sent.ok) return fail("webhook failed", 502);
    const pending = (await getPending(env)).filter((x) => !(x.agentId === p.agentId && x.routineSlug === p.routineSlug && x.action === p.action));
    await env.KV.put("pending", JSON.stringify([...pending, p]));
    return json({ ok: true, pending: p });
  }

  return fail("not found", 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return api(req, env, url);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
