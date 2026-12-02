#!/usr/bin/env python3
"""Laburen sync: reads the fleet data on this box (read-only) and uploads it.

Source of truth: one export per bot, written by the bot itself with its official tools:
  <EXPORT_DIR>/<agentId>.json  {agentId, agentName, exportedAt, routines:[{id, name, state, trigger, cron, lastRun, prompt}]}
Fallback, only for bots WITHOUT an export (shown as "sin sincronizar"; the mirror can be stale):
  <AGENTS_DIR>/<agentId>/automations/<slug>/automation.json  (+ runs.json)
Bot names, descriptions and avatars: <AGENTS_DIR>/<agentId>/profile.json, avatar.png.

Env: LABUREN_URL (default https://laburen.lulox.com.ar), LABUREN_SYNC_TOKEN or LABUREN_TOKEN_FILE
(default /workspace/secrets/laburen-sync-token), AGENTS_DIR (default /home/box/agent-data/agents),
LABUREN_EXPORT_DIR (default /workspace/laburen-data).
Flags: --dry-run prints a summary; --print prints the JSON payload; nothing is uploaded with either.
Never prints the token.
"""
import base64, io, json, os, re, sys, urllib.request
from datetime import datetime

AGENTS_DIR = os.environ.get("AGENTS_DIR", "/home/box/agent-data/agents")
EXPORT_DIR = os.environ.get("LABUREN_EXPORT_DIR", "/workspace/laburen-data")
DELETED = os.path.join(os.path.dirname(AGENTS_DIR), "deleted-agents.json")
URL = os.environ.get("LABUREN_URL", "https://laburen.lulox.com.ar").rstrip("/") + "/api/sync"
TOKEN_FILE = os.environ.get("LABUREN_TOKEN_FILE", "/workspace/secrets/laburen-sync-token")


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def to_ms(value):
    """ISO-8601 (with offset, optional fraction) or epoch ms -> epoch ms, else None."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value)
    if not isinstance(value, str):
        return None
    s = value.strip().replace("Z", "+00:00")
    s = re.sub(r"(\.\d{6})\d+", r"\1", s)
    try:
        return int(datetime.fromisoformat(s).timestamp() * 1000)
    except ValueError:
        return None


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


def run_status(raw):
    s = str(raw or "").lower()
    if s in ("succeeded", "success", "ok", "completed"):
        return "ok"
    if s in ("failed", "error", "errored"):
        return "error"
    return s or "?"


def split_cron(raw):
    """'CRON_TZ=America/Mendoza 0 10 2 12 *' -> ('0 10 2 12 *', 'America/Mendoza'); 'None' -> (None, None)."""
    if not isinstance(raw, str) or raw.strip().lower() in ("", "none", "null"):
        return None, None
    s, tz = raw.strip(), None
    m = re.match(r"CRON_TZ=(\S+)\s+(.*)$", s)
    if m:
        tz, s = m.group(1), m.group(2)
    return s, tz


def export_trigger(r):
    label = str(r.get("trigger") or "")[:160]
    cron, tz = split_cron(r.get("cron"))
    if cron:
        t = {"type": "cron", "schedule": cron, "label": label}
        if tz:
            t["tz"] = tz
        return t
    if "webhook" in label.lower():
        return {"type": "webhook", "label": label}
    return {"type": "other", "label": label}


def from_export(data):
    """One export file -> (exportedAt ms, routines). Returns None if the file is unusable."""
    if not isinstance(data, dict) or not isinstance(data.get("routines"), list):
        return None
    exported = to_ms(data.get("exportedAt"))
    if exported is None:
        return None
    out = []
    for r in data["routines"]:
        if not isinstance(r, dict) or not r.get("id"):
            continue
        last = r.get("lastRun") if isinstance(r.get("lastRun"), dict) else None
        at = to_ms(last.get("at")) if last else None
        last_run = {"status": run_status(last.get("status")), "at": at} if last and at else None
        out.append({
            "slug": str(r["id"]), "name": r.get("name") or str(r["id"]), "prompt": r.get("prompt") or "",
            "trigger": export_trigger(r), "enabled": r.get("state") == "enabled", "source": "export",
            "lastRun": last_run, "lastRunAt": at,
            "runs": [{"id": "last", "startedAt": at, "finishedAt": at, "status": last_run["status"]}] if last_run else [],
        })
    return exported, out


def from_mirror(agent_dir):
    autos = os.path.join(agent_dir, "automations")
    out = []
    if not os.path.isdir(autos):
        return out
    for slug in sorted(os.listdir(autos)):
        a = read_json(os.path.join(autos, slug, "automation.json"))
        if not isinstance(a, dict):
            continue
        trig = a.get("trigger") or (a.get("triggerPresentation") or {}).get("trigger")
        if not trig and a.get("schedule"):
            trig = {"type": "cron", "schedule": a["schedule"]}
        runs = read_json(os.path.join(autos, slug, "runs.json"), [])
        runs = runs if isinstance(runs, list) else []
        newest = max((x for x in runs if isinstance(x, dict) and isinstance(x.get("startedAt"), (int, float))), key=lambda x: x["startedAt"], default=None)
        out.append({
            "slug": slug, "name": a.get("name") or slug, "prompt": a.get("prompt") or "", "trigger": trig,
            "enabled": a.get("enabled") is True, "source": "mirror", "provenance": a.get("provenance"),
            "createdAt": a.get("createdAt"), "lastRunAt": a.get("lastRunAt"),
            "lastRun": {"status": run_status(newest.get("status")), "at": int(newest["startedAt"])} if newest else None,
            "runs": runs,
        })
    return out


def collect():
    deleted = set((read_json(DELETED, {}) or {}).get("agents", {}) or {})
    bots, routines = [], []
    for agent_id in sorted(os.listdir(AGENTS_DIR)):
        base = os.path.join(AGENTS_DIR, agent_id)
        profile = read_json(os.path.join(base, "profile.json"))
        if agent_id in deleted or not isinstance(profile, dict):
            continue
        exp = from_export(read_json(os.path.join(EXPORT_DIR, agent_id + ".json")))
        if exp:
            exported, rs = exp
        else:
            exported, rs = None, from_mirror(base)
        bots.append({"id": agent_id, "name": profile.get("name") or "Bot", "description": profile.get("description") or "", "avatar": avatar(os.path.join(base, "avatar.png")), "exportedAt": exported})
        routines += [dict(r, agentId=agent_id) for r in rs]
    return {"bots": bots, "routines": routines}


def main():
    data = collect()
    if "--print" in sys.argv:
        for b in data["bots"]:
            b["avatar"] = bool(b["avatar"])
        print(json.dumps(data, ensure_ascii=False))
        return 0
    if "--dry-run" in sys.argv:
        for b in data["bots"]:
            n = sum(1 for r in data["routines"] if r["agentId"] == b["id"])
            print(f"{b['id'][:8]} {b['name']:<12} {'export ' if b['exportedAt'] else 'MIRROR '} routines={n}")
        print(f"bots={len(data['bots'])} routines={len(data['routines'])} exported={sum(1 for b in data['bots'] if b['exportedAt'])}")
        return 0
    token = os.environ.get("LABUREN_SYNC_TOKEN") or open(TOKEN_FILE).read().strip()
    req = urllib.request.Request(URL, data=json.dumps(data).encode(), method="POST", headers={"content-type": "application/json", "authorization": f"Bearer {token}", "user-agent": "laburen-sync/2"})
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
