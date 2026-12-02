/** Pure helpers (no bindings): validation, reconciling pending requests, signing. */
import type { Action, Pending, Routine, Snapshot, Trigger, Run, Bot } from "../src/types.ts";

export const ACTIONS: readonly Action[] = ["pause", "resume", "update"];
export const MAX_PROMPT = 20_000;
export const PENDING_TTL = 48 * 3600_000;

const str = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ID = /^[a-z0-9-]{1,80}$/i;

function trigger(v: unknown, depth = 0): Trigger | null {
  if (!v || typeof v !== "object" || depth > 2) return null;
  const t = v as Record<string, unknown>;
  const type = str(t.type, 40);
  if (!type) return null;
  const label = str(t.label, 160) || undefined;
  if (type === "cron") return { type, schedule: str(t.schedule, 80), label, tz: str(t.tz, 60) || undefined };
  if (type === "webhook" || type === "other") return { type, label };
  if (type === "group") return { type, listeners: (Array.isArray(t.listeners) ? t.listeners : []).slice(0, 20).map((x) => trigger(x, depth + 1)).filter(Boolean) as Trigger[] };
  if (type === "github") return { type, repo: str(t.repo, 120), events: (Array.isArray(t.events) ? t.events : []).map((e) => str(e, 40)).slice(0, 10), ciBranch: str(t.ciBranch, 80) || undefined };
  return { type };
}

function run(v: unknown): Run | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const startedAt = num(r.startedAt);
  if (startedAt === null) return null;
  return { id: str(r.id, 80), trigger: str(r.trigger, 40) || undefined, startedAt, finishedAt: num(r.finishedAt), status: str(r.status, 40) || "?", detail: str(r.detail, 400) || undefined, errorKind: str(r.errorKind, 60) || undefined };
}

function lastRun(v: unknown): { status: string; at: number } | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const at = num(r.at);
  return at === null ? null : { status: str(r.status, 40) || "?", at };
}

/** Parses an untrusted sync body into a Snapshot, or an error string. */
export function parseSnapshot(body: unknown, now: number): Snapshot | string {
  if (!body || typeof body !== "object") return "body";
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.bots) || !Array.isArray(b.routines)) return "bots/routines";
  const bots: Bot[] = [];
  for (const x of b.bots.slice(0, 100)) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (!ID.test(str(o.id, 80))) return "bot.id";
    const avatar = str(o.avatar, 60_000);
    bots.push({ id: str(o.id, 80), name: str(o.name, 80) || "Bot", description: str(o.description, 600), avatar: avatar.startsWith("data:image/") ? avatar : null, exportedAt: num(o.exportedAt) });
  }
  const routines: Routine[] = [];
  for (const x of b.routines.slice(0, 500)) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (!ID.test(str(o.agentId, 80)) || !ID.test(str(o.slug, 80))) return "routine.id";
    routines.push({
      agentId: str(o.agentId, 80),
      slug: str(o.slug, 80),
      name: str(o.name, 160) || str(o.slug, 80),
      prompt: str(o.prompt, MAX_PROMPT * 2),
      trigger: trigger(o.trigger),
      enabled: o.enabled === true,
      provenance: str(o.provenance, 40) || undefined,
      createdAt: num(o.createdAt),
      lastRunAt: num(o.lastRunAt),
      source: o.source === "export" ? "export" : "mirror",
      lastRun: lastRun(o.lastRun),
      runs: (Array.isArray(o.runs) ? o.runs : []).map(run).filter(Boolean).sort((a, b) => b!.startedAt - a!.startedAt).slice(0, 30) as Run[],
    });
  }
  return { syncedAt: now, bots, routines };
}

export type ActionInput = { agentId: string; routineSlug: string; action: Action; prompt?: string };

export function parseAction(body: unknown, snap: Snapshot | null): ActionInput | string {
  if (!body || typeof body !== "object") return "body";
  const b = body as Record<string, unknown>;
  const agentId = str(b.agentId, 80), routineSlug = str(b.routineSlug, 80), action = str(b.action, 10) as Action;
  if (!ACTIONS.includes(action)) return "action";
  if (!snap?.routines.some((r) => r.agentId === agentId && r.slug === routineSlug)) return "routine";
  if (action !== "update") return { agentId, routineSlug, action };
  if (typeof b.prompt !== "string" || !b.prompt.trim() || b.prompt.length > MAX_PROMPT) return "prompt";
  return { agentId, routineSlug, action, prompt: b.prompt };
}

/** True once the synced routine shows what the request asked for. */
export function applied(p: Pending, r: Routine | undefined): boolean {
  if (!r) return false;
  if (p.action === "pause") return !r.enabled;
  if (p.action === "resume") return r.enabled;
  return r.prompt.trim() === (p.prompt ?? "").trim();
}

/** Drops pending requests the snapshot already reflects, or that expired. */
export function reconcile(pending: Pending[], snap: Snapshot, now: number): Pending[] {
  return pending.filter((p) => now - p.at < PENDING_TTL && !applied(p, snap.routines.find((r) => r.agentId === p.agentId && r.slug === p.routineSlug)));
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** `t=<ms>,v1=<hex HMAC-SHA256(key, "<t>.<body>")>` */
export async function signature(key: string, body: string, t: number): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${t},v1=${hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${body}`)))}`;
}

export function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Rate-limit key: the IPv4 address, or the /64 of an IPv6 one (one household or host). */
export function ipKey(ip: string | null): string {
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const parts = head.split(":").filter(Boolean);
  const fill = tail ? 8 - parts.length - tail.split(":").length : 8 - parts.length;
  return [...parts, ...Array(Math.max(0, fill)).fill("0"), ...(tail ? tail.split(":") : [])].slice(0, 4).join(":").toLowerCase();
}
