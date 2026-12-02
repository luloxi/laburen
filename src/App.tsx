import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleCheck, CircleDashed, CircleX, Clock, ExternalLink, GitBranch, History, Hourglass, Layers, LogOut, Maximize, Minimize, RefreshCw, Save, Search, Undo2, Webhook, X, Zap } from "lucide-react";
import type { Action, Bot, Pending, Routine, State, Trigger } from "./types";
import { ago, duration, triggerText, triggerTip, when } from "./format";

type Filter = "all" | "on" | "off";
const ACTION_TEXT: Record<Action, string> = { pause: "pausar", resume: "activar", update: "cambiar el prompt" };
const STALE_MS = 30 * 60_000;
const inFrame = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

async function call<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { "x-laburen": "1" };
  const init: RequestInit = { credentials: "same-origin", headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.method = "POST";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

const key = (agentId: string, slug: string) => `${agentId}/${slug}`;

function TriggerIcon({ t, size = 16 }: { t: Trigger | null; size?: number }) {
  const type = t?.type === "group" ? (t as { listeners: Trigger[] }).listeners[0]?.type : t?.type;
  if (t?.type === "group" && (t as { listeners: Trigger[] }).listeners.length > 1) return <Layers size={size} />;
  if (type === "cron") return <Clock size={size} />;
  if (type === "webhook") return <Webhook size={size} />;
  if (type === "github") return <GitBranch size={size} />;
  return <Zap size={size} />;
}

function Avatar({ bot, size = 40 }: { bot: Bot; size?: number }) {
  return bot.avatar ? (
    <img className="avatar" src={bot.avatar} alt="" width={size} height={size} />
  ) : (
    <span className="avatar ph" style={{ width: size, height: size }}>{bot.name.slice(0, 1)}</span>
  );
}

function Switch({ on, pending, disabled, tip, onClick }: { on: boolean; pending: boolean; disabled: boolean; tip: string; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={tip} data-tip={tip} className={`switch${on ? " on" : ""}${pending ? " pending" : ""}`} disabled={disabled} onClick={(e) => (e.stopPropagation(), onClick())}>
      <span />
    </button>
  );
}

function RunDots({ r }: { r: Routine }) {
  if (!r.runs.length) return <span className="dots none" data-tip="Sin runs registrados"><CircleDashed size={12} /></span>;
  return (
    <span className="dots" aria-label={`${r.runs.length} runs`}>
      {r.runs.slice(0, 8).reverse().map((x) => (
        <i key={x.id || x.startedAt} className={x.status === "ok" ? "ok" : x.finishedAt ? "err" : "live"} data-tip={`${when(x.startedAt)} · ${x.status}${x.detail ? ` · ${x.detail}` : ""}`} />
      ))}
    </span>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    call<{ google?: string }>("/api/config").then(({ data }) => {
      if (!alive || !data.google) return;
      const init = () => {
        const g = (window as any).google?.accounts?.id;
        if (!g || !ref.current) return;
        g.initialize({
          client_id: data.google,
          callback: async (r: { credential: string }) => {
            const res = await call<{ ok?: boolean }>("/api/login", { credential: r.credential });
            res.data.ok ? onDone() : setErr(res.status === 403 ? "Esta cuenta no tiene acceso" : "No se pudo entrar");
          },
        });
        g.renderButton(ref.current, { theme: document.documentElement.dataset.theme === "light" ? "outline" : "filled_black", size: "large", shape: "pill", text: "signin_with", locale: "es" });
      };
      if ((window as any).google?.accounts?.id) return init();
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = init;
      document.head.appendChild(s);
    });
    return () => {
      alive = false;
    };
  }, [onDone]);
  return (
    <main className="login">
      <img src="/icon.svg" alt="" width={88} height={88} />
      <h1>Laburen</h1>
      <div ref={ref} className="gbtn" />
      {err && <p className="err" role="alert">{err}</p>}
      {inFrame && (
        <a className="icon-btn" href={location.origin} target="_blank" rel="noreferrer" data-tip="Abrir en pestaña" aria-label="Abrir en pestaña">
          <ExternalLink size={18} />
        </a>
      )}
    </main>
  );
}

function Drawer({ r, bot, pending, canAct, onClose, onAct }: { r: Routine; bot?: Bot; pending: Pending[]; canAct: boolean; onClose: () => void; onAct: (a: Action, prompt?: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(r.prompt);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(r.prompt), [r.agentId, r.slug, r.prompt]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);
  const upd = pending.find((p) => p.action === "update");
  const toggle = pending.find((p) => p.action !== "update");
  const on = toggle ? toggle.action === "resume" : r.enabled;
  const dirty = draft.trim() !== r.prompt.trim();
  const act = async (a: Action, p?: string) => {
    setBusy(true);
    await onAct(a, p);
    setBusy(false);
  };
  const noHook = "Falta conectar el webhook";
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" aria-label={r.name}>
        <header>
          {bot && <Avatar bot={bot} size={32} />}
          <div className="dt">
            <h2>{r.name}</h2>
            <span className="muted" data-tip={triggerTip(r.trigger)}>
              <TriggerIcon t={r.trigger} size={14} /> {triggerText(r.trigger)}
            </span>
          </div>
          <Switch on={on} pending={!!toggle} disabled={!canAct || busy} tip={!canAct ? noHook : toggle ? `Pedido: ${ACTION_TEXT[toggle.action]} · ${ago(toggle.at)}` : on ? "Pausar" : "Activar"} onClick={() => act(on ? "pause" : "resume")} />
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar" data-tip="Cerrar (Esc)">
            <X size={18} />
          </button>
        </header>
        <section className="prompt">
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} aria-label="Prompt" maxLength={20000} />
          <div className="row">
            {upd && (
              <span className="chip" data-tip={`Pedido ${ago(upd.at)}; se ve al sincronizar`}>
                <Hourglass size={14} />
              </span>
            )}
            <span className="grow" />
            <button type="button" className="icon-btn" disabled={!dirty || busy} onClick={() => setDraft(r.prompt)} aria-label="Deshacer" data-tip="Deshacer">
              <Undo2 size={18} />
            </button>
            <button type="button" className="btn primary" disabled={!dirty || busy || !canAct || !draft.trim()} onClick={() => act("update", draft)} aria-label="Guardar prompt" data-tip={canAct ? "Pedir el cambio al bot" : noHook}>
              <Save size={16} />
            </button>
          </div>
        </section>
        <section className="runs">
          <h3>
            <History size={14} /> {r.runs.length}
          </h3>
          {r.runs.length ? (
            <ul>
              {r.runs.map((x) => (
                <li key={x.id || x.startedAt} className={x.status === "ok" ? "ok" : "err"}>
                  {x.status === "ok" ? <CircleCheck size={16} /> : <CircleX size={16} />}
                  <span data-tip={new Date(x.startedAt).toLocaleString("es-AR")}>{when(x.startedAt)}</span>
                  <span className="muted">{duration(x.startedAt, x.finishedAt)}</span>
                  {x.detail && <span className="detail" title={x.detail}>{x.detail}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted"><CircleDashed size={14} /></p>
          )}
        </section>
      </aside>
    </>
  );
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [auth, setAuth] = useState<"loading" | "in" | "out">("loading");
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [full, setFull] = useState(!!document.fullscreenElement);
  const [spin, setSpin] = useState(false);

  const load = useCallback(async () => {
    setSpin(true);
    const { status, data } = await call<State>("/api/state").catch(() => ({ status: 0, data: null as unknown as State }));
    setSpin(false);
    if (status === 401) return setAuth("out");
    if (status === 200) {
      setState(data);
      setAuth("in");
    } else setToast("Sin conexión");
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 60_000);
    const f = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", f);
    return () => (clearInterval(t), document.removeEventListener("fullscreenchange", f));
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const snap = state?.snapshot;
  const pendingBy = useMemo(() => {
    const m = new Map<string, Pending[]>();
    for (const p of state?.pending ?? []) m.set(key(p.agentId, p.routineSlug), [...(m.get(key(p.agentId, p.routineSlug)) ?? []), p]);
    return m;
  }, [state?.pending]);

  const lanes = useMemo(() => {
    if (!snap) return [];
    const needle = q.trim().toLowerCase();
    return snap.bots
      .map((bot) => ({
        bot,
        routines: snap.routines
          .filter((r) => r.agentId === bot.id)
          .filter((r) => filter === "all" || (filter === "on") === r.enabled)
          .filter((r) => !needle || `${r.name} ${r.slug} ${r.prompt} ${bot.name}`.toLowerCase().includes(needle))
          .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => b.routines.length - a.routines.length || a.bot.name.localeCompare(b.bot.name));
  }, [snap, filter, q]);

  const act = async (r: Routine, action: Action, prompt?: string) => {
    const { status, data } = await call<{ ok?: boolean; pending?: Pending; error?: string }>("/api/action", { agentId: r.agentId, routineSlug: r.slug, action, prompt });
    if (status === 401) return setAuth("out"), false;
    if (!data.ok || !data.pending) {
      setToast(status === 503 ? "Falta conectar el webhook" : status === 429 ? "Muchos pedidos, esperá un minuto" : "El bot no recibió el pedido");
      return false;
    }
    setState((s) => (s ? { ...s, pending: [...s.pending.filter((p) => !(p.agentId === r.agentId && p.routineSlug === r.slug && p.action === action)), data.pending!] } : s));
    setToast(`Pedido: ${ACTION_TEXT[action]}`);
    return true;
  };

  if (auth === "loading") return <main className="login"><img src="/icon.svg" alt="" width={64} height={64} className="pulse" /></main>;
  if (auth === "out") return <Login onDone={load} />;

  const total = snap?.routines.length ?? 0;
  const active = snap?.routines.filter((r) => r.enabled).length ?? 0;
  const stale = !snap || Date.now() - snap.syncedAt > STALE_MS;
  const openR = open && snap ? snap.routines.find((r) => key(r.agentId, r.slug) === open) : undefined;
  const canAct = !!state?.webhook;
  const empty = lanes.filter((l) => !l.routines.length);
  const filled = lanes.filter((l) => l.routines.length);

  return (
    <div className="app">
      <header className="top">
        <img src="/icon.svg" alt="" width={28} height={28} />
        <strong className="brand">Laburen</strong>
        <div className="seg" role="radiogroup" aria-label="Filtro">
          {([["all", `Todas · ${total}`, <Layers key="a" size={16} />], ["on", `Activas · ${active}`, <span key="o" className="led on" />], ["off", `Pausadas · ${total - active}`, <span key="f" className="led" />]] as const).map(([v, tip, icon]) => (
            <button key={v} type="button" role="radio" aria-checked={filter === v} aria-label={tip} data-tip={tip} className={filter === v ? "sel" : ""} onClick={() => setFilter(v)}>
              {icon}
              <small>{v === "all" ? total : v === "on" ? active : total - active}</small>
            </button>
          ))}
        </div>
        <label className="search" data-tip="Buscar">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar" aria-label="Buscar" />
        </label>
        <span className="grow" />
        <button type="button" className={`icon-btn sync${stale ? " stale" : ""}`} onClick={load} aria-label="Actualizar" data-tip={snap ? `Sincronizado ${ago(snap.syncedAt)}` : "Sin sincronizar todavía"}>
          <RefreshCw size={18} className={spin ? "spin" : ""} />
        </button>
        {!inFrame && (
          <button type="button" className="icon-btn hide-sm" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())} aria-label="Pantalla completa" data-tip="Pantalla completa">
            {full ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
        )}
        {inFrame && (
          <a className="icon-btn hide-sm" href={location.origin} target="_blank" rel="noreferrer" aria-label="Abrir en pestaña" data-tip="Abrir en pestaña">
            <ExternalLink size={18} />
          </a>
        )}
        <button type="button" className="icon-btn" onClick={async () => (await call("/api/logout", {}), setAuth("out"))} aria-label="Salir" data-tip={`Salir (${state?.email ?? ""})`}>
          <LogOut size={18} />
        </button>
      </header>

      <main className="canvas">
        {!snap && (
          <div className="empty">
            <CircleDashed size={40} />
          </div>
        )}
        {filled.map(({ bot, routines }) => (
          <section className="lane" key={bot.id}>
            <div className="node bot" data-tip={bot.description}>
              <Avatar bot={bot} />
              <div>
                <strong>{bot.name}</strong>
                <small className="muted">{routines.length}</small>
              </div>
            </div>
            <div className="branch">
              {routines.map((r) => {
                const k = key(r.agentId, r.slug);
                const pend = pendingBy.get(k) ?? [];
                const toggle = pend.find((p) => p.action !== "update");
                const on = toggle ? toggle.action === "resume" : r.enabled;
                return (
                  <div key={k} className={`node routine${on ? "" : " off"}`} role="button" tabIndex={0} onClick={() => setOpen(k)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(k))}>
                    <span className="ticon" data-tip={triggerTip(r.trigger)}>
                      <TriggerIcon t={r.trigger} />
                    </span>
                    <div className="rt">
                      <strong>{r.name}</strong>
                      <small className="muted" data-tip={triggerTip(r.trigger)}>{triggerText(r.trigger)}</small>
                    </div>
                    <RunDots r={r} />
                    {pend.length > 0 && (
                      <span className="chip" data-tip={pend.map((p) => `Pedido: ${ACTION_TEXT[p.action]} · ${ago(p.at)}`).join("\n")}>
                        <Hourglass size={14} />
                      </span>
                    )}
                    <Switch on={on} pending={!!toggle} disabled={!canAct} tip={!canAct ? "Falta conectar el webhook" : toggle ? `Pedido: ${ACTION_TEXT[toggle.action]}` : on ? "Pausar" : "Activar"} onClick={() => act(r, on ? "pause" : "resume")} />
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {empty.length > 0 && filter === "all" && !q && (
          <section className="idle" aria-label="Sin rutinas">
            {empty.map(({ bot }) => (
              <span key={bot.id} className="idle-bot" data-tip={`${bot.name} · sin rutinas`}>
                <Avatar bot={bot} size={32} />
              </span>
            ))}
          </section>
        )}
      </main>

      {openR && <Drawer r={openR} bot={snap?.bots.find((b) => b.id === openR.agentId)} pending={pendingBy.get(open!) ?? []} canAct={canAct} onClose={() => setOpen(null)} onAct={(a, p) => act(openR, a, p)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
