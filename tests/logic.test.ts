import { test } from "node:test";
import assert from "node:assert/strict";
import { ipKey, parseAction, parseSnapshot, reconcile, signature, PENDING_TTL } from "../worker/logic.ts";
import { cronText } from "../src/format.ts";
import type { Snapshot } from "../src/types.ts";

const body = {
  bots: [{ id: "a1", name: "Alfred", description: "x", avatar: "javascript:alert(1)" }],
  routines: [{ agentId: "a1", slug: "r-1", name: "R", prompt: "hola", trigger: { type: "cron", schedule: "5 8 */3 * *" }, enabled: true, runs: [{ id: "x", startedAt: 1, status: "ok" }, { startedAt: 5, status: "error" }, { nope: 1 }] }],
};

test("parseSnapshot keeps only safe, typed fields", () => {
  const s = parseSnapshot(body, 100) as Snapshot;
  assert.equal(s.syncedAt, 100);
  assert.equal(s.bots[0].avatar, null);
  assert.deepEqual(s.routines[0].runs.map((r) => r.startedAt), [5, 1]);
  assert.equal(parseSnapshot({ bots: [{ id: "../x" }], routines: [] }, 1), "bot.id");
  assert.equal(parseSnapshot({ bots: [], routines: [{ agentId: "a1", slug: "a b" }] }, 1), "routine.id");
});

test("parseAction only accepts known routines and real prompts", () => {
  const s = parseSnapshot(body, 1) as Snapshot;
  assert.deepEqual(parseAction({ agentId: "a1", routineSlug: "r-1", action: "pause" }, s), { agentId: "a1", routineSlug: "r-1", action: "pause" });
  assert.equal(parseAction({ agentId: "a1", routineSlug: "otra", action: "pause" }, s), "routine");
  assert.equal(parseAction({ agentId: "a1", routineSlug: "r-1", action: "delete" }, s), "action");
  assert.equal(parseAction({ agentId: "a1", routineSlug: "r-1", action: "update", prompt: "  " }, s), "prompt");
  assert.equal((parseAction({ agentId: "a1", routineSlug: "r-1", action: "update", prompt: "nuevo" }, s) as { prompt: string }).prompt, "nuevo");
});

test("reconcile drops what the sync already shows, and expired requests", () => {
  const s = parseSnapshot(body, 1) as Snapshot;
  const now = 10_000;
  const p = (action: "pause" | "resume" | "update", at = now, prompt?: string) => ({ id: action, agentId: "a1", routineSlug: "r-1", action, at, prompt });
  const left = reconcile([p("pause"), p("resume"), p("update", now, "hola"), p("update", now, "otro"), p("pause", now - PENDING_TTL - 1)], s, now);
  assert.deepEqual(left.map((x) => `${x.action}:${x.prompt ?? ""}`), ["pause:", "update:otro"]);
});

test("signature is HMAC-SHA256 over t.body", async () => {
  const sig = await signature("k", '{"a":1}', 1700000000000);
  const { createHmac } = await import("node:crypto");
  assert.equal(sig, `t=1700000000000,v1=${createHmac("sha256", "k").update('1700000000000.{"a":1}').digest("hex")}`);
});

test("cronText reads the common shapes", () => {
  assert.equal(cronText("17 9 * * 0"), "Domingos 09:17");
  assert.equal(cronText("5 8 */3 * *"), "Cada 3 días 08:05");
  assert.equal(cronText("0 9 9 9 *"), "9 de septiembre 09:00");
  assert.equal(cronText("*/10 * * * *"), "Cada 10 min");
  assert.equal(cronText("0 9 * * 1-5"), "Días hábiles 09:00");
  assert.equal(cronText("weird"), "weird");
});

test("ipKey groups IPv6 by /64 and keeps IPv4", () => {
  assert.equal(ipKey("203.0.113.9"), "203.0.113.9");
  assert.equal(ipKey("2a09:bac5:9b:3adc::5dd:61"), "2a09:bac5:9b:3adc");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0");
  assert.equal(ipKey(null), "local");
});
