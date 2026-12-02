/**
 * Laburen Worker: login (Google or Genki's lulox_sso cookie), the fleet snapshot the box
 * sync uploads, and change requests sent to a Grok Bot webhook routine.
 */
import type { Pending, Snapshot, State } from "../src/types.ts";
import { ipKey, parseAction, parseSnapshot, reconcile, sameString, signature } from "./logic.ts";

type Env = {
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

const SESSION = "laburen_s";
const SESSION_TTL = 30 * 24 * 3600;
const enc = new TextEncoder();

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (error: string, status = 400) => json({ ok: false, error }, status);

const b64u = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data))));
}

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const allowed = (env: Env, email: string) => env.ALLOWED_EMAILS.split(",").map((e) => e.trim().toLowerCase()).includes(email.toLowerCase());

/** Signed `payload.sig` cookie (our session or Genki's lulox_sso; same format). */
async function readSigned(raw: string | null, secret: string | undefined): Promise<string | null> {
  if (!raw || !secret || secret.length < 32 || raw.length > 4096) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig || !sameString(await hmac(secret, payload), sig)) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(unb64u(payload))) as { email?: unknown; exp?: unknown };
    return typeof d.email === "string" && typeof d.exp === "number" && d.exp > Date.now() ? d.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function userOf(req: Request, env: Env): Promise<string | null> {
  const email = (await readSigned(cookie(req, SESSION), env.SESSION_SECRET)) ?? (await readSigned(cookie(req, "lulox_sso"), env.LULOX_SSO_SECRET));
  return email && allowed(env, email) ? email : null;
}

async function sessionCookie(env: Env, email: string): Promise<string> {
  const payload = b64u(enc.encode(JSON.stringify({ v: 1, email, exp: Date.now() + SESSION_TTL * 1000 })));
  return `${SESSION}=${payload}.${await hmac(env.SESSION_SECRET!, payload)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`;
}

// Google ID token, verified locally against Google's JWKS (RS256; aud, iss, exp, email_verified).
let jwks: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null;
async function verifyGoogle(token: string, aud: string): Promise<string | null> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return null;
  try {
    const head = JSON.parse(new TextDecoder().decode(unb64u(h)));
    const claims = JSON.parse(new TextDecoder().decode(unb64u(p)));
    if (head.alg !== "RS256") return null;
    if (!jwks || Date.now() - jwks.at > 3600_000) jwks = { at: Date.now(), keys: ((await (await fetch("https://www.googleapis.com/oauth2/v3/certs")).json()) as { keys: [] }).keys };
    const jwk = jwks.keys.find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64u(s), enc.encode(`${h}.${p}`));
    const iss = ["accounts.google.com", "https://accounts.google.com"].includes(claims.iss);
    if (!ok || !iss || claims.aud !== aud || !(claims.exp > Date.now() / 1000) || claims.email_verified !== true) return null;
    return String(claims.email).toLowerCase();
  } catch {
    return null;
  }
}

const getSnap = (env: Env) => env.KV.get<Snapshot>("snapshot", "json");
const getPending = async (env: Env) => (await env.KV.get<Pending[]>("pending", "json")) ?? [];

async function sendWebhook(env: Env, body: Record<string, unknown>): Promise<boolean> {
  const raw = JSON.stringify(body);
  const res = await fetch(env.WEBHOOK_URL!, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.WEBHOOK_KEY}`,
      "x-automation-key": env.WEBHOOK_KEY!,
      "x-laburen-signature": await signature(env.WEBHOOK_KEY!, raw, Date.now()),
    },
    body: raw,
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  return !!res?.ok;
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const ip = ipKey(req.headers.get("cf-connecting-ip"));

  // The box uploads the fleet mirror here (bearer token, not a user session).
  if (path === "/api/sync" && req.method === "POST") {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!env.SYNC_TOKEN || !token || !sameString(token, env.SYNC_TOKEN)) return fail("unauthorized", 401);
    if (Number(req.headers.get("content-length") ?? 0) > 3_000_000) return fail("too large", 413);
    const snap = parseSnapshot(await req.json().catch(() => null), Date.now());
    if (typeof snap === "string") return fail(`invalid: ${snap}`);
    const before = await getPending(env);
    const pending = reconcile(before, snap, Date.now());
    await env.KV.put("snapshot", JSON.stringify(snap));
    if (pending.length !== before.length) await env.KV.put("pending", JSON.stringify(pending));
    return json({ ok: true, bots: snap.bots.length, routines: snap.routines.length, resolved: before.length - pending.length });
  }

  const { success } = await (path === "/api/login" ? env.LOGIN_RL : env.RL).limit({ key: ip });
  if (!success) return fail("rate", 429);

  if (path === "/api/config") return json({ google: env.GOOGLE_CLIENT_ID });

  if (path === "/api/login" && req.method === "POST") {
    if (!env.SESSION_SECRET) return fail("not configured", 503);
    const { credential } = ((await req.json().catch(() => ({}))) ?? {}) as { credential?: string };
    const email = typeof credential === "string" ? await verifyGoogle(credential, env.GOOGLE_CLIENT_ID) : null;
    if (!email || !allowed(env, email)) return fail("forbidden", 403);
    return json({ ok: true, email }, 200, { "set-cookie": await sessionCookie(env, email) });
  }

  if (path === "/api/logout" && req.method === "POST") return json({ ok: true }, 200, { "set-cookie": `${SESSION}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });

  const email = await userOf(req, env);
  if (!email) return fail("unauthorized", 401);

  if (path === "/api/state" && req.method === "GET") {
    const state: State = { snapshot: await getSnap(env), pending: await getPending(env), webhook: !!(env.WEBHOOK_URL && env.WEBHOOK_KEY), email };
    return json(state);
  }

  if (path === "/api/action" && req.method === "POST") {
    if (!env.WEBHOOK_URL || !env.WEBHOOK_KEY) return fail("webhook", 503);
    const input = parseAction(await req.json().catch(() => null), await getSnap(env));
    if (typeof input === "string") return fail(`invalid: ${input}`);
    const p: Pending = { id: crypto.randomUUID(), ...input, at: Date.now() };
    const ok = await sendWebhook(env, { requestId: p.id, agentId: p.agentId, routineSlug: p.routineSlug, action: p.action, ...(p.prompt !== undefined ? { prompt: p.prompt } : {}), requestedAt: new Date(p.at).toISOString(), requestedBy: email, source: "laburen" });
    if (!ok) return fail("webhook failed", 502);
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
