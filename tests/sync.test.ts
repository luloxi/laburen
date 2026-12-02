import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function fleet() {
  const root = mkdtempSync(join(tmpdir(), "laburen-"));
  const agents = join(root, "agents"), exports = join(root, "exports");
  mkdirSync(agents); mkdirSync(exports);
  const bot = (id: string, name: string, autos: Record<string, object> = {}) => {
    mkdirSync(join(agents, id), { recursive: true });
    writeFileSync(join(agents, id, "profile.json"), JSON.stringify({ name, description: `${name} desc` }));
    for (const [slug, a] of Object.entries(autos)) {
      mkdirSync(join(agents, id, "automations", slug), { recursive: true });
      writeFileSync(join(agents, id, "automations", slug, "automation.json"), JSON.stringify(a));
    }
  };
  bot("aaaa", "Exported", { "old-one": { name: "Old mirror", prompt: "stale", enabled: true, schedule: "0 9 * * *" } });
  bot("bbbb", "Mirror", { "fallback": { name: "Fallback", prompt: "mirror prompt", enabled: false, schedule: "5 8 * * *" } });
  bot("cccc", "Empty");
  writeFileSync(join(exports, "aaaa.json"), JSON.stringify({
    agentId: "aaaa", agentName: "Exported", exportedAt: "2026-12-02T18:21:44.001872-03:00",
    routines: [
      { id: "plan-del-lunes", name: "Plan", state: "enabled", trigger: "Every Monday", cron: "CRON_TZ=America/Buenos_Aires 0 9 * * 1", lastRun: { status: "succeeded", at: "2026-11-30T09:18:16-03:00" }, prompt: "p1" },
      { id: "hook", name: "Hook", state: "paused", trigger: "When a webhook fires", cron: "None", lastRun: null, prompt: "p2" },
      { id: "tick", name: "Tick", state: "paused", trigger: "Every 10 minutes", cron: "@every 10m", lastRun: { status: "failed", at: "2026-11-07T19:37:14-03:00" }, prompt: "p3" },
    ],
  }));
  return { agents, exports, root };
}

const run = (f: ReturnType<typeof fleet>) =>
  JSON.parse(execFileSync("python3", ["scripts/sync.py", "--print"], { env: { ...process.env, AGENTS_DIR: f.agents, LABUREN_EXPORT_DIR: f.exports }, encoding: "utf8" }));

test("export is the truth; the mirror only fills bots without an export", () => {
  const out = run(fleet());
  assert.deepEqual(out.bots.map((b: { id: string; exportedAt: number | null }) => [b.id, b.exportedAt !== null]), [["aaaa", true], ["bbbb", false], ["cccc", false]]);
  const slugs = out.routines.map((r: { agentId: string; slug: string }) => `${r.agentId}/${r.slug}`);
  assert.deepEqual(slugs, ["aaaa/plan-del-lunes", "aaaa/hook", "aaaa/tick", "bbbb/fallback"]);
  const [plan, hook, tick, fb] = out.routines;
  assert.equal(plan.enabled, true);
  assert.equal(plan.source, "export");
  assert.deepEqual(plan.trigger, { type: "cron", schedule: "0 9 * * 1", label: "Every Monday", tz: "America/Buenos_Aires" });
  assert.equal(plan.lastRun.status, "ok");
  assert.equal(plan.lastRun.at, Date.parse("2026-11-30T09:18:16-03:00"));
  assert.equal(hook.enabled, false);
  assert.equal(hook.trigger.type, "webhook");
  assert.equal(hook.lastRun, null);
  assert.equal(tick.trigger.schedule, "@every 10m");
  assert.equal(tick.lastRun.status, "error");
  assert.equal(fb.source, "mirror");
  assert.equal(out.bots[0].exportedAt, Math.floor(Date.parse("2026-12-02T18:21:44.001-03:00")));
});

test("a broken export falls back to the mirror instead of showing nothing", () => {
  const f = fleet();
  writeFileSync(join(f.exports, "aaaa.json"), "{ not json");
  const out = run(f);
  assert.equal(out.bots[0].exportedAt, null);
  assert.deepEqual(out.routines.filter((r: { agentId: string }) => r.agentId === "aaaa").map((r: { slug: string; source: string }) => `${r.slug}:${r.source}`), ["old-one:mirror"]);
});
