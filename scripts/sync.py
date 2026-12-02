#!/usr/bin/env python3
"""Laburen sync: reads the Grok Bot fleet mirror on this box (read-only) and uploads it.

Reads, never writes:
  <AGENTS_DIR>/<agentId>/profile.json                       name, description
  <AGENTS_DIR>/<agentId>/avatar.png                         (optional, shrunk to 96px)
  <AGENTS_DIR>/<agentId>/automations/<slug>/automation.json  routine (enabled, prompt, trigger)
  <AGENTS_DIR>/<agentId>/automations/<slug>/runs.json        runs (optional)

Env: LABUREN_URL (default https://laburen.lulox.com.ar), LABUREN_SYNC_TOKEN or LABUREN_TOKEN_FILE
(default /workspace/secrets/laburen-sync-token), AGENTS_DIR (default /home/box/agent-data/agents).
Flags: --dry-run prints a summary instead of uploading. Never prints the token.
"""
import base64, io, json, os, sys, urllib.request

AGENTS_DIR = os.environ.get("AGENTS_DIR", "/home/box/agent-data/agents")
DELETED = os.path.join(os.path.dirname(AGENTS_DIR), "deleted-agents.json")
URL = os.environ.get("LABUREN_URL", "https://laburen.lulox.com.ar").rstrip("/") + "/api/sync"
TOKEN_FILE = os.environ.get("LABUREN_TOKEN_FILE", "/workspace/secrets/laburen-sync-token")


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def avatar(path):
    try:
        from PIL import Image
        im = Image.open(path).convert("RGB")
        im.thumbnail((96, 96))
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=80)
        return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:
        return None


def collect():
    deleted = set((read_json(DELETED, {}) or {}).get("agents", {}) or {})
    bots, routines = [], []
    for agent_id in sorted(os.listdir(AGENTS_DIR)):
        base = os.path.join(AGENTS_DIR, agent_id)
        profile = read_json(os.path.join(base, "profile.json"))
        if agent_id in deleted or not isinstance(profile, dict):
            continue
        bots.append({"id": agent_id, "name": profile.get("name") or "Bot", "description": profile.get("description") or "", "avatar": avatar(os.path.join(base, "avatar.png"))})
        autos = os.path.join(base, "automations")
        if not os.path.isdir(autos):
            continue
        for slug in sorted(os.listdir(autos)):
            a = read_json(os.path.join(autos, slug, "automation.json"))
            if not isinstance(a, dict):
                continue
            trig = a.get("trigger") or (a.get("triggerPresentation") or {}).get("trigger")
            if not trig and a.get("schedule"):
                trig = {"type": "cron", "schedule": a["schedule"]}
            runs = read_json(os.path.join(autos, slug, "runs.json"), [])
            routines.append({
                "agentId": agent_id, "slug": slug, "name": a.get("name") or slug, "prompt": a.get("prompt") or "",
                "trigger": trig, "enabled": a.get("enabled") is True, "provenance": a.get("provenance"),
                "createdAt": a.get("createdAt"), "lastRunAt": a.get("lastRunAt"),
                "runs": runs if isinstance(runs, list) else [],
            })
    return {"bots": bots, "routines": routines}


def main():
    data = collect()
    if "--dry-run" in sys.argv:
        for r in data["routines"]:
            print(f"{r['agentId'][:8]} {r['slug']:<40} {'on ' if r['enabled'] else 'off'} runs={len(r['runs'])}")
        print(f"bots={len(data['bots'])} routines={len(data['routines'])}")
        return 0
    token = os.environ.get("LABUREN_SYNC_TOKEN") or open(TOKEN_FILE).read().strip()
    req = urllib.request.Request(URL, data=json.dumps(data).encode(), method="POST", headers={"content-type": "application/json", "authorization": f"Bearer {token}", "user-agent": "laburen-sync/1"})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            print(res.read().decode())
            return 0
    except urllib.error.HTTPError as e:
        print(f"sync failed: HTTP {e.code} {e.read().decode()[:200]}", file=sys.stderr)
    except Exception as e:
        print(f"sync failed: {type(e).__name__}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
