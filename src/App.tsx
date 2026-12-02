import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleX, Clock, ExternalLink, GitBranch, History, Hourglass, LayoutList, Layers, LogOut, Maximize, Minimize, Rows3, RefreshCw, Save, Search, Undo2, Webhook, X, Zap } from "lucide-react";
import type { Action, Bot, Pending, Routine, State, Trigger } from "./types";
import { ago, botStale, changedLines, duration, triggerText, triggerTip, when } from "./format";

type View = "list" | "bots";
const ACTION_TEXT: Record<Action, string> = { pause: "pausar", resume: "activar", update: "cambiar el prompt" };
const STALE_SYNC_MS = 30 * 60_000;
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

const key = (r: { agentId: string; slug: string }) => `${r.agentId}/${r.slug}`;

function TriggerIcon({ t, size = 14 }: { t: Trigger | null; size?: number }) {
  if (t?.type === "group" && (t as { listeners: Trigger[] }).listeners.length > 1) return <Layers size={size} />;
  const type = t?.type === "group" ? (t as { listeners: Trigger[] }).listeners[0]?.type : t?.type;
  if (type === "cron") return <Clock size={size} />;
  if (type === "webhook") return <Webhook size={size} />;
  if (type === "github") return <GitBranch size={size} />;
  return <Zap size={size} />;
}

function Thumb({ bot, size = 28 }: { bot: Bot; size?: number }) {
  return bot.avatar ? (
    <img className="avatar" src={bot.avatar} alt={bot.name} width={size} height={size} />
  ) : (
    <span className="avatar ph" style={{ width: size, height: size, fontSize: size * 0.42 }}>{bot.name.slice(0, 1)}</span>
  );
}

/** Subtle marker: this bot has no recent export of its own, so what is shown may be old. */
function StaleMark({ bot, now }: { bot: Bot; now: number }) {
  if (!botStale(bot.exportedAt, now)) return null;
  return (
    <span className="stale-mark" data-tip={bot.exportedAt ? `Sin sincronizar · último export ${ago(bot.exportedAt, now)}` : "Sin sincronizar · el bot todavía no exportó sus rutinas"}>
      <CircleAlert size={13} />
    </span>
  );
}

function Switch({ on, pending, disabled, tip, onClick }: { on: boolean; pending: boolean; disabled: boolean; tip: string; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={tip} data-tip={tip} className={`switch${on ? " on" : ""}${pending ? " pending" : ""}`} disabled={disabled} onClick={(e) => (e.stopPropagation(), onClick())}>
      <span />
    </button>
  );
}

function LastRun({ r, now }: { r: Routine; now: number }) {
  const l = r.lastRun ?? (r.runs[0] ? { status: r.runs[0].status, at: r.runs[0].startedAt } : null);
  if (!l) return <span className="last none" data-tip="Sin runs"><CircleDashed size={13} /></span>;
  const cls = l.status === "ok" ? "ok" : l.status === "error" ? "err" : "other";
  return (
    <span className={`last ${cls}`} data-tip={`${when(l.at)} · ${l.status}`}>
      <i />
      <span>{ago(l.at, now)}</span>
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
      <img src="/icon.svg" alt="" width={72} height={72} />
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

/** Full-screen document editor for one routine's prompt. */
function Editor({ r, bot, pending, canAct, now, onClose, onAct }: { r: Routine; bot?: Bot; pending: Pending[]; canAct: boolean; now: number; onClose: () => void; onAct: (a: Action, prompt?: string) => Promise<boolean> }) {
  const [base, setBase] = useState(r.prompt);
  const [draft, setDraft] = useState(r.prompt);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = draft !== base;
  const lines = dirty ? changedLines(base, draft) : 0;

  // The synced prompt changed under us (and we have no edits): follow it.
  useEffect(() => {
    if (draft === base) {
      setBase(r.prompt);
      setDraft(r.prompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.prompt]);

  useLayoutEffect(() => {
    const a = area.current;
    if (!a) return;
    a.style.height = "auto";
    a.style.height = `${a.scrollHeight}px`;
  }, [draft]);

  const save = useCallback(async () => {
    if (!dirty || busy || !canAct || !draft.trim()) return;
    setBusy(true);
    const ok = await onAct("update", draft);
    setBusy(false);
    if (ok) setBase(draft);
  }, [dirty, busy, canAct, draft, onAct]);

  const close = useCallback(() => {
    if (dirty && !confirm("Hay cambios sin guardar. ¿Descartarlos?")) return;
    onClose();
  }, [dirty, onClose]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") (e.preventDefault(), save());
      else if (e.key === "Escape") close();
    };
    addEventListener("keydown", k);
    const b = (e: BeforeUnloadEvent) => dirty && e.preventDefault();
    addEventListener("beforeunload", b);
    return () => (removeEventListener("keydown", k), removeEventListener("beforeunload", b));
  }, [save, close, dirty]);

  const upd = pending.find((p) => p.action === "update");
  const toggle = pending.find((p) => p.action !== "update");
  const on = toggle ? toggle.action === "resume" : r.enabled;
  const noHook = "Falta conectar el webhook";
  const toggleNow = async () => {
    setBusy(true);
    await onAct(on ? "pause" : "resume");
    setBusy(false);
  };

  return (
    <div className="editor" role="dialog" aria-label={r.name}>
      <header className="ed-top">
        <button type="button" className="icon-btn" onClick={close} aria-label="Cerrar" data-tip="Cerrar (Esc)">
          <X size={18} />
        </button>
        {bot && <Thumb bot={bot} size={28} />}
        <h2>{r.name}</h2>
        <span className="grow" />
        {dirty && (
          <span className="changes" data-tip={`${lines} ${lines === 1 ? "línea" : "líneas"} sin guardar`}>
            {lines}
          </span>
        )}
        {upd && !dirty && (
          <span className="chip" data-tip={`Pedido ${ago(upd.at, now)}; se ve al sincronizar`}>
            <Hourglass size={14} />
          </span>
        )}
        <button type="button" className="btn" disabled={!dirty || busy} onClick={() => setDraft(base)} aria-label="Descartar" data-tip="Descartar cambios">
          <Undo2 size={16} />
          <span className="lbl">Descartar</span>
        </button>
        <button type="button" className="btn primary" disabled={!dirty || busy || !canAct || !draft.trim()} onClick={save} aria-label="Guardar" data-tip={canAct ? "Guardar (Ctrl/⌘ + S)" : noHook}>
          <Save size={16} />
          <span className="lbl">Guardar</span>
        </button>
      </header>
      <div className="ed-body">
        <div className="ed-scroll">
          <article className="sheet">
            <textarea ref={area} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} aria-label="Prompt" maxLength={20000} autoFocus />
          </article>
        </div>
        <aside className="ed-side">
          <div className="side-row">
            <Switch on={on} pending={!!toggle} disabled={!canAct || busy} tip={!canAct ? noHook : toggle ? `Pedido: ${ACTION_TEXT[toggle.action]} · ${ago(toggle.at, now)}` : on ? "Pausar" : "Activar"} onClick={toggleNow} />
            <span className="muted" data-tip={triggerTip(r.trigger)}>
              <TriggerIcon t={r.trigger} /> {triggerText(r.trigger)}
            </span>
          </div>
          {bot && (
            <div className="side-row muted" data-tip={bot.description}>
              <Thumb bot={bot} size={20} />
              <span>{bot.name}</span>
              <StaleMark bot={bot} now={now} />
              <span className="grow" />
              <span data-tip={bot.exportedAt ? new Date(bot.exportedAt).toLocaleString("es-AR") : "Sin export"}>
                <RefreshCw size={12} /> {bot.exportedAt ? ago(bot.exportedAt, now) : "—"}
              </span>
            </div>
          )}
          <h3>
            <History size={14} /> {r.runs.length}
          </h3>
          {r.runs.length ? (
            <ul className="runs">
              {r.runs.map((x) => (
                <li key={x.id || x.startedAt} className={x.status === "ok" ? "ok" : "err"}>
                  {x.status === "ok" ? <CircleCheck size={15} /> : <CircleX size={15} />}
                  <span data-tip={new Date(x.startedAt).toLocaleString("es-AR")}>{when(x.startedAt)}</span>
                  <span className="muted">{duration(x.startedAt, x.finishedAt)}</span>
                  {x.detail && <span className="detail" title={x.detail}>{x.detail}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted"><CircleDashed size={14} /></p>
          )}
        </aside>
      </div>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [auth, setAuth] = useState<"loading" | "in" | "out">("loading");
  const [view, setView] = useState<View>(() => (localStorage.getItem("laburen:view") === "bots" ? "bots" : "list"));
  const [botFilter, setBotFilter] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState("");
  const [full, setFull] = useState(!!document.fullscreenElement);
  const [spin, setSpin] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    setSpin(true);
    const { status, data } = await call<State>("/api/state").catch(() => ({ status: 0, data: null as unknown as State }));
    setSpin(false);
    setNow(Date.now());
    if (status === 401 || status === 403) return setAuth("out");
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

  const pickView = (v: View) => (setView(v), localStorage.setItem("laburen:view", v));

  const snap = state?.snapshot;
  const pendingBy = useMemo(() => {
    const m = new Map<string, Pending[]>();
    for (const p of state?.pending ?? []) {
      const k = key({ agentId: p.agentId, slug: p.routineSlug });
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return m;
  }, [state?.pending]);

  const botById = useMemo(() => new Map((snap?.bots ?? []).map((b) => [b.id, b])), [snap]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of snap?.routines ?? []) c.set(r.agentId, (c.get(r.agentId) ?? 0) + 1);
    return c;
  }, [snap]);

  const effectiveOn = (r: Routine) => {
    const t = (pendingBy.get(key(r)) ?? []).find((p) => p.action !== "update");
    return t ? t.action === "resume" : r.enabled;
  };

  const visible = useMemo(() => {
    if (!snap) return [];
    const needle = q.trim().toLowerCase();
    return snap.routines
      .filter((r) => !botFilter || r.agentId === botFilter)
      .filter((r) => !needle || `${r.name} ${r.slug} ${r.prompt} ${botById.get(r.agentId)?.name ?? ""}`.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }, [snap, botFilter, q, botById]);

  const act = async (r: Routine, action: Action, prompt?: string) => {
    const { status, data } = await call<{ ok?: boolean; pending?: Pending; error?: string }>("/api/action", { agentId: r.agentId, routineSlug: r.slug, action, prompt });
    if (status === 401 || status === 403) return setAuth("out"), false;
    if (!data.ok || !data.pending) {
      setToast(status === 503 ? "Falta conectar el webhook" : status === 429 ? "Muchos pedidos, esperá un minuto" : "El bot no recibió el pedido");
      return false;
    }
    setState((s) => (s ? { ...s, pending: [...s.pending.filter((p) => !(p.agentId === r.agentId && p.routineSlug === r.slug && p.action === action)), data.pending!] } : s));
    setToast(`Pedido: ${ACTION_TEXT[action]}`);
    return true;
  };

  if (auth === "loading") return <main className="login"><img src="/icon.svg" alt="" width={56} height={56} className="pulse" /></main>;
  if (auth === "out") return <Login onDone={load} />;

  const stale = !snap || Date.now() - snap.syncedAt > STALE_SYNC_MS;
  const canAct = !!state?.webhook;
  const openR = open && snap ? snap.routines.find((r) => key(r) === open) : undefined;
  const bots = snap?.bots ?? [];
  const active = visible.filter((r) => r.enabled);
  const paused = visible.filter((r) => !r.enabled);

  const Row = ({ r }: { r: Routine }) => {
    const bot = botById.get(r.agentId);
    const pend = pendingBy.get(key(r)) ?? [];
    const toggle = pend.find((p) => p.action !== "update");
    const on = effectiveOn(r);
    const old = bot ? botStale(bot.exportedAt, now) : true;
    return (
      <div className={`item${on ? "" : " off"}${old ? " old" : ""}`} role="button" tabIndex={0} onClick={() => setOpen(key(r))} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(key(r)))}>
        {bot && view === "list" && (
          <span className="who" data-tip={bot.name}>
            <Thumb bot={bot} />
          </span>
        )}
        <div className="rt">
          <strong>{r.name}</strong>
          <small className="muted" data-tip={triggerTip(r.trigger)}>
            <TriggerIcon t={r.trigger} size={12} /> {triggerText(r.trigger)}
          </small>
        </div>
        {old && bot && <StaleMark bot={bot} now={now} />}
        <LastRun r={r} now={now} />
        {pend.length > 0 && (
          <span className="chip" data-tip={pend.map((p) => `Pedido: ${ACTION_TEXT[p.action]} · ${ago(p.at, now)}`).join("\n")}>
            <Hourglass size={13} />
          </span>
        )}
        <Switch on={on} pending={!!toggle} disabled={!canAct} tip={!canAct ? "Falta conectar el webhook" : toggle ? `Pedido: ${ACTION_TEXT[toggle.action]}` : on ? "Pausar" : "Activar"} onClick={() => act(r, on ? "pause" : "resume")} />
      </div>
    );
  };

  const toggleBot = (id: string) => setExpanded((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));

  return (
    <div className="app">
      <header className="top">
        <img src="/icon.svg" alt="" width={26} height={26} />
        <strong className="brand">Laburen</strong>
        <nav className="strip" aria-label="Bots">
          {bots.map((b) => (
            <button key={b.id} type="button" className={`chipbot${botFilter === b.id ? " sel" : ""}${counts.get(b.id) ? "" : " empty"}`} aria-pressed={botFilter === b.id} aria-label={b.name} data-tip={`${b.name}${botStale(b.exportedAt, now) ? " · sin sincronizar" : ""}`} onClick={() => setBotFilter(botFilter === b.id ? null : b.id)}>
              <Thumb bot={b} size={34} />
              <b className="badge">{counts.get(b.id) ?? 0}</b>
              {botStale(b.exportedAt, now) && <i className="dot" />}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <div className="seg" role="radiogroup" aria-label="Vista">
          <button type="button" role="radio" aria-checked={view === "list"} className={view === "list" ? "sel" : ""} data-tip="Lista" aria-label="Lista" onClick={() => pickView("list")}>
            <LayoutList size={16} />
          </button>
          <button type="button" role="radio" aria-checked={view === "bots"} className={view === "bots" ? "sel" : ""} data-tip="Por bot" aria-label="Por bot" onClick={() => pickView("bots")}>
            <Rows3 size={16} />
          </button>
        </div>
        <label className="search" data-tip="Buscar">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar" aria-label="Buscar" />
        </label>
        <button type="button" className={`icon-btn sync${stale ? " stale" : ""}`} onClick={load} aria-label="Actualizar" data-tip={snap ? `Sincronizado ${ago(snap.syncedAt, now)}` : "Sin sincronizar todavía"}>
          <RefreshCw size={17} className={spin ? "spin" : ""} />
        </button>
        {!inFrame && (
          <button type="button" className="icon-btn hide-sm" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())} aria-label="Pantalla completa" data-tip="Pantalla completa">
            {full ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        )}
        {inFrame && (
          <a className="icon-btn hide-sm" href={location.origin} target="_blank" rel="noreferrer" aria-label="Abrir en pestaña" data-tip="Abrir en pestaña">
            <ExternalLink size={17} />
          </a>
        )}
        <button type="button" className="icon-btn" onClick={async () => (await call("/api/logout", {}), setAuth("out"))} aria-label="Salir" data-tip={`Salir (${state?.email ?? ""})`}>
          <LogOut size={17} />
        </button>
      </header>

      <main className="content">
        {!snap && <div className="empty"><CircleDashed size={36} /></div>}
        {snap && view === "list" && (
          <>
            {[[true, active] as const, [false, paused] as const].map(([on, list]) =>
              list.length ? (
                <section className="group" key={String(on)}>
                  <h3 className="gh">
                    <span className={`led${on ? " on" : ""}`} data-tip={on ? "Activas" : "Pausadas"} />
                    <span className="muted">{list.length}</span>
                  </h3>
                  <div className="list">
                    {list.map((r) => (
                      <Row key={key(r)} r={r} />
                    ))}
                  </div>
                </section>
              ) : null,
            )}
            {!visible.length && <div className="empty"><CircleDashed size={36} /></div>}
          </>
        )}
        {snap && view === "bots" && (
          <div className="botlist">
            {bots
              .filter((b) => !botFilter || b.id === botFilter)
              .map((b) => {
                const rs = visible.filter((r) => r.agentId === b.id);
                if (q.trim() && !rs.length) return null;
                const isOpen = expanded.has(b.id) || !!q.trim();
                return (
                  <section key={b.id} className={`botcard${isOpen ? " open" : ""}`}>
                    <button type="button" className="bothead" aria-expanded={isOpen} onClick={() => toggleBot(b.id)}>
                      <Thumb bot={b} size={36} />
                      <strong>{b.name}</strong>
                      <b className="count">{counts.get(b.id) ?? 0}</b>
                      <StaleMark bot={b} now={now} />
                      <span className="grow" />
                      <span className="muted small" data-tip={b.exportedAt ? `Export: ${new Date(b.exportedAt).toLocaleString("es-AR")}` : "Sin export"}>
                        <RefreshCw size={11} /> {b.exportedAt ? ago(b.exportedAt, now) : "—"}
                      </span>
                      <ChevronRight size={16} className="chev" />
                    </button>
                    <div className="botbody">
                      <div className="list">
                        {rs.map((r) => (
                          <Row key={key(r)} r={r} />
                        ))}
                        {!rs.length && <p className="muted none"><CircleDashed size={14} /></p>}
                      </div>
                    </div>
                  </section>
                );
              })}
          </div>
        )}
      </main>

      {openR && <Editor key={key(openR)} r={openR} bot={botById.get(openR.agentId)} pending={pendingBy.get(open!) ?? []} canAct={canAct} now={now} onClose={() => setOpen(null)} onAct={(a, p) => act(openR, a, p)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
