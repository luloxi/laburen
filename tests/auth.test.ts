import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  authOf,
  csrfOk,
  isAllowed,
  readSession,
  readSso,
  signSession,
  signSso,
  SESSION_COOKIE,
  SSO_COOKIE,
} from "../worker/auth.ts";
import { api, type Env } from "../worker/index.ts";
import { signature } from "../worker/logic.ts";

const SECRET = "a".repeat(32);
const OTHER = "b".repeat(32);
const OWNER = "lucianoolivabianco@gmail.com";
const GUEST = "otra@example.com";
const now = Date.now();

test("wrangler allowlist is only the owner's Google account", () => {
  const raw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  const vars = JSON.parse(raw).vars;
  assert.deepEqual(vars.ALLOWED_EMAILS.split(",").map((e: string) => e.trim()), [OWNER]);
});

test("readSso accepts a Genki-shaped cookie and rejects the rest", async () => {
  const ok = await signSso(OWNER, SECRET, 60_000, now);
  assert.equal(await readSso(ok, SECRET, now), OWNER);
  assert.equal(await readSso(ok, OTHER, now), null);
  assert.equal(await readSso(ok, SECRET, now + 61_000), null);
  assert.equal(await readSso(ok.slice(0, -2) + "aa", SECRET, now), null);
  assert.equal(await readSso(await signSso(OWNER, SECRET, 60_000, now, { v: 2 }), SECRET, now), null);
  assert.equal(await readSso(await signSso(OWNER, SECRET, 60_000, now + 120_000), SECRET, now), null);
  assert.equal(await readSso("not-a-cookie", SECRET, now), null);
  assert.equal(await readSso(ok, "short", now), null);
});

test("authOf: anon, owner, and a valid cookie for someone else", async () => {
  const env = { SESSION_SECRET: SECRET, LULOX_SSO_SECRET: SECRET, ALLOWED_EMAILS: OWNER };
  assert.deepEqual(await authOf(null, env, now), { status: "anon" });
  assert.deepEqual(await authOf(`${SSO_COOKIE}=${await signSso(OWNER, SECRET, 60_000, now)}`, env, now), { status: "ok", email: OWNER });
  assert.deepEqual(await authOf(`${SSO_COOKIE}=${await signSso(GUEST, SECRET, 60_000, now)}`, env, now), { status: "forbidden", email: GUEST });
  assert.deepEqual(await authOf(`${SESSION_COOKIE}=${await signSession(OWNER, SECRET, now)}`, env, now), { status: "ok", email: OWNER });
  assert.equal(isAllowed(OWNER, GUEST), false);
  assert.equal(isAllowed(OWNER, OWNER), true);
});

test("csrfOk needs same Origin and the custom header", () => {
  const url = "https://laburen.lulox.com.ar/api/action";
  const headers = (h: Record<string, string>) => new Request(url, { method: "POST", headers: h });
  assert.equal(csrfOk(headers({ origin: "https://laburen.lulox.com.ar", "x-laburen": "1" })), true);
  assert.equal(csrfOk(headers({ origin: "https://evil.example", "x-laburen": "1" })), false);
  assert.equal(csrfOk(headers({ origin: "https://genki.lulox.com.ar", "x-laburen": "1" })), false);
  assert.equal(csrfOk(headers({ origin: "https://laburen.lulox.com.ar" })), false);
  assert.equal(csrfOk(headers({ "x-laburen": "1" })), false);
});

function kv(init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    get: async (k: string, t?: string) => {
      const v = m.get(k);
      if (v == null) return null;
      return t === "json" ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => {
      m.set(k, v);
    },
  };
}

function env(over: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("") } as Env["ASSETS"],
    KV: kv({
      snapshot: {
        syncedAt: now,
        bots: [{ id: "a1", name: "Alfred", description: "" }],
        routines: [{ agentId: "a1", slug: "r-1", name: "R", prompt: "hola", trigger: { type: "cron", schedule: "0 9 * * *" }, enabled: true, runs: [] }],
      },
      pending: [],
    }) as unknown as KVNamespace,
    RL: { limit: async () => ({ success: true }) },
    LOGIN_RL: { limit: async () => ({ success: true }) },
    GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
    ALLOWED_EMAILS: OWNER,
    SESSION_SECRET: SECRET,
    LULOX_SSO_SECRET: SECRET,
    SYNC_TOKEN: "sync-token-test-000000000000000000000000",
    WEBHOOK_URL: "https://webhook.test/hook",
    WEBHOOK_KEY: "webhook-key-test",
    ...over,
  } as Env;
}

const origin = "https://laburen.lulox.com.ar";
const csrf = { origin, "x-laburen": "1", "content-type": "application/json" };

async function req(path: string, init: RequestInit, e = env()) {
  return api(new Request(`https://laburen.lulox.com.ar${path}`, init), e);
}

async function cookieHeader(email = OWNER, kind: "sso" | "session" = "sso") {
  const v = kind === "sso" ? await signSso(email, SECRET, 3_600_000, now) : await signSession(email, SECRET, now);
  return `${kind === "sso" ? SSO_COOKIE : SESSION_COOKIE}=${v}`;
}

test("reads of state require the owner's verified session", async () => {
  assert.equal((await req("/api/state", { method: "GET" })).status, 401);
  assert.equal((await req("/api/state", { method: "GET", headers: { cookie: await cookieHeader(GUEST) } })).status, 403);
  const expired = `${SSO_COOKIE}=${await signSso(OWNER, SECRET, 1, now - 10_000)}`;
  assert.equal((await req("/api/state", { method: "GET", headers: { cookie: expired } })).status, 401);
  const res = await req("/api/state", { method: "GET", headers: { cookie: await cookieHeader() } });
  assert.equal(res.status, 200);
  const body = await res.json() as { email: string; webhook: boolean; snapshot: { routines: { prompt: string }[] } };
  assert.equal(body.email, OWNER);
  assert.equal(body.webhook, true);
  assert.equal(body.snapshot.routines[0].prompt, "hola");
});

test("mutations without the owner's session or CSRF are rejected", async () => {
  const pause = { agentId: "a1", routineSlug: "r-1", action: "pause" };
  assert.equal((await req("/api/action", { method: "POST", headers: csrf, body: JSON.stringify(pause) })).status, 401);
  assert.equal((await req("/api/action", { method: "POST", headers: { ...csrf, cookie: await cookieHeader(GUEST) }, body: JSON.stringify(pause) })).status, 403);
  assert.equal((await req("/api/action", { method: "POST", headers: { cookie: await cookieHeader(), "content-type": "application/json" }, body: JSON.stringify(pause) })).status, 403);
  assert.equal((await req("/api/action", { method: "POST", headers: { origin: "https://evil.example", "x-laburen": "1", cookie: await cookieHeader(), "content-type": "application/json" }, body: JSON.stringify(pause) })).status, 403);
  assert.equal((await req("/api/login", { method: "POST", body: JSON.stringify({ credential: "x" }) })).status, 403);
  assert.equal((await req("/api/logout", { method: "POST" })).status, 403);
  assert.equal((await req("/api/state", { method: "DELETE", headers: { ...csrf, cookie: await cookieHeader() } })).status, 404);
});

test("sync only accepts SYNC_TOKEN, never a user session", async () => {
  const body = JSON.stringify({ bots: [{ id: "a1", name: "A", description: "" }], routines: [] });
  assert.equal((await req("/api/sync", { method: "POST", headers: { ...csrf, cookie: await cookieHeader() }, body })).status, 401);
  assert.equal((await req("/api/sync", { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json" }, body })).status, 401);
  const res = await req("/api/sync", { method: "POST", headers: { authorization: "Bearer sync-token-test-000000000000000000000000", "content-type": "application/json" }, body });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, bots: 1, routines: 0, resolved: 0 });
});

test("a valid action reaches the webhook with the signed headers and is marked pending", async () => {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, headers, body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const res = await req("/api/action", { method: "POST", headers: { ...csrf, cookie: await cookieHeader() }, body: JSON.stringify({ agentId: "a1", routineSlug: "r-1", action: "pause" }) });
    assert.equal(res.status, 200);
    const data = await res.json() as { ok: boolean; pending: { action: string } };
    assert.equal(data.ok, true);
    assert.equal(data.pending.action, "pause");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://webhook.test/hook");
    assert.equal(calls[0].headers.authorization, "Bearer webhook-key-test");
    assert.equal(calls[0].headers["x-automation-key"], "webhook-key-test");
    const payload = JSON.parse(calls[0].body);
    assert.equal(payload.action, "pause");
    assert.equal(payload.source, "laburen");
    assert.equal(payload.requestedBy, OWNER);
    const [t] = calls[0].headers["x-laburen-signature"].split(",")[0].split("=").slice(1);
    const expected = await signature("webhook-key-test", calls[0].body, Number(t));
    assert.equal(calls[0].headers["x-laburen-signature"], expected);
  } finally {
    globalThis.fetch = original;
  }
});

test("webhook-ping is token-gated and sends action ping", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(init?.body ?? ""));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    assert.equal((await req("/api/webhook-ping", { method: "POST" })).status, 401);
    const res = await req("/api/webhook-ping", { method: "POST", headers: { authorization: "Bearer sync-token-test-000000000000000000000000" } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, status: 200 });
    assert.equal(JSON.parse(calls[0]).action, "ping");
    assert.equal(JSON.parse(calls[0]).source, "laburen");
  } finally {
    globalThis.fetch = original;
  }
});
