/**
 * Sessions, allowlist and CSRF. The lulox_sso cookie is issued by Genki
 * (Domain=.lulox.com.ar, SameSite=Lax, Secure, HttpOnly). laburen.lulox.com.ar
 * and genki.lulox.com.ar are same-site, so Lax is sent in the Genki iframe;
 * SameSite=None is not needed and would weaken the cookie.
 */
import { sameString } from "./logic.ts";

export const SESSION_COOKIE = "laburen_s";
export const SSO_COOKIE = "lulox_sso";
export const SESSION_TTL = 30 * 24 * 3600;
export const CLIENT_HEADER = "x-laburen";

const enc = new TextEncoder();

export const b64url = (bytes: Uint8Array | ArrayBuffer): string => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const unb64url = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function hmacBytes(secret: string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function allowlist(raw: string | undefined): string[] {
  return (raw ?? "").split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export const isAllowed = (raw: string | undefined, email: string) => allowlist(raw).includes(email.toLowerCase());

type Claims = { email: string; exp: number; iat?: number; v?: number };

function claimsOf(payload: string): Claims | null {
  try {
    const d = JSON.parse(new TextDecoder().decode(unb64url(payload))) as { email?: unknown; exp?: unknown; iat?: unknown; v?: unknown };
    if (typeof d.email !== "string" || !d.email.includes("@") || typeof d.exp !== "number") return null;
    return { email: d.email.trim().toLowerCase(), exp: d.exp, iat: typeof d.iat === "number" ? d.iat : undefined, v: typeof d.v === "number" ? d.v : undefined };
  } catch {
    return null;
  }
}

async function openSigned(raw: string | null, secret: string | undefined, now: number, strictSso: boolean): Promise<string | null> {
  if (!raw || !secret || secret.length < 32 || raw.length > 4096) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  try {
    if (!sameBytes(await hmacBytes(secret, payload), unb64url(sig))) return null;
    const c = claimsOf(payload);
    if (!c || c.exp <= now) return null;
    if (strictSso) {
      if (c.v !== 1 || c.iat === undefined || c.iat > now + 60_000) return null;
    } else if ((c.v !== undefined && c.v !== 1) || (c.iat !== undefined && c.iat > now + 60_000)) return null;
    return c.email;
  } catch {
    return null;
  }
}

/** Genki's lulox_sso: v=1, iat, exp (ms), signed with LULOX_SSO_SECRET. */
export const readSso = (raw: string | null, secret: string | undefined, now = Date.now()) => openSigned(raw, secret, now, true);

/** Laburen's own session cookie (email + exp; v/iat checked when present). */
export const readSession = (raw: string | null, secret: string | undefined, now = Date.now()) => openSigned(raw, secret, now, false);

export type Auth = { status: "ok"; email: string } | { status: "anon" } | { status: "forbidden"; email: string };

export async function authOf(
  cookieHeader: string | null,
  env: { SESSION_SECRET?: string; LULOX_SSO_SECRET?: string; ALLOWED_EMAILS: string },
  now = Date.now(),
): Promise<Auth> {
  const email = (await readSession(cookieValue(cookieHeader, SESSION_COOKIE), env.SESSION_SECRET, now)) ?? (await readSso(cookieValue(cookieHeader, SSO_COOKIE), env.LULOX_SSO_SECRET, now));
  if (!email) return { status: "anon" };
  if (!isAllowed(env.ALLOWED_EMAILS, email)) return { status: "forbidden", email };
  return { status: "ok", email };
}

export async function signCookie(payload: Record<string, unknown>, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return `${body}.${b64url(await hmacBytes(secret, body))}`;
}

export async function signSso(email: string, secret: string, ttlMs: number, now = Date.now(), extra: Record<string, unknown> = {}): Promise<string> {
  return signCookie({ v: 1, email: email.trim().toLowerCase(), name: "", picture: "", iat: now, exp: now + ttlMs, ...extra }, secret);
}

export async function signSession(email: string, secret: string, now = Date.now()): Promise<string> {
  return signCookie({ v: 1, email: email.trim().toLowerCase(), iat: now, exp: now + SESSION_TTL * 1000 }, secret);
}

export function sessionSetCookie(value: string): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`;
}

export function sessionClearCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/**
 * Mutations need a matching Origin (same-origin fetch from the Laburen page, including
 * when that page is framed by Genki) and the custom header, which a plain form cannot set.
 */
export function csrfOk(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin || origin !== new URL(req.url).origin) return false;
  return sameString((req.headers.get(CLIENT_HEADER) ?? "").toLowerCase(), "1");
}
