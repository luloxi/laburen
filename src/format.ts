import type { Trigger } from "./types";

const DAYS = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const hm = (h: string, m: string) => `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
const isNum = (s: string) => /^\d+$/.test(s);

/** Short Spanish reading of a 5-field cron; the raw value goes in the tooltip. */
export function cronText(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return cron;
  const [m, h, dom, mon, dow] = f;
  const every = (s: string) => s.match(/^\*\/(\d+)$/)?.[1];
  if (every(m) && h === "*" && dom === "*" && mon === "*" && dow === "*") return `Cada ${every(m)} min`;
  if (m === "*" && h === "*" && dom === "*" && mon === "*" && dow === "*") return "Cada minuto";
  if (!isNum(m)) return cron;
  if (every(h) && dom === "*" && mon === "*" && dow === "*") return `Cada ${every(h)} h`;
  if (h === "*" && dom === "*" && mon === "*" && dow === "*") return `Cada hora, :${m.padStart(2, "0")}`;
  if (!isNum(h)) return cron;
  const at = hm(h, m);
  if (dom === "*" && mon === "*" && dow === "*") return `Todos los días ${at}`;
  if (every(dom) && mon === "*" && dow === "*") return `Cada ${every(dom)} días ${at}`;
  if (dom === "*" && mon === "*" && /^[\d,-]+$/.test(dow)) {
    if (dow === "1-5") return `Días hábiles ${at}`;
    const names = dow.split(",").map((d) => DAYS[Number(d) % 7]).filter(Boolean);
    return names.length ? `${names.join(", ").replace(/^./, (c) => c.toUpperCase())} ${at}` : cron;
  }
  if (isNum(dom) && mon === "*" && dow === "*") return `Día ${dom} de cada mes ${at}`;
  if (isNum(dom) && isNum(mon) && dow === "*") return `${dom} de ${MONTHS[Number(mon) - 1] ?? mon} ${at}`;
  return cron;
}

export function triggerText(t: Trigger | null): string {
  if (!t) return "Sin disparador";
  if (t.type === "cron") return cronText(String((t as { schedule?: string }).schedule ?? ""));
  if (t.type === "webhook") return "Webhook";
  if (t.type === "github") {
    const g = t as { repo?: string; events?: string[] };
    return `${g.repo?.replace(/^[^/]+\//, "") ?? "GitHub"}${g.events?.length ? ` · ${g.events.join(", ")}` : ""}`;
  }
  if (t.type === "group") {
    const l = (t as { listeners: Trigger[] }).listeners;
    return l.length === 1 ? triggerText(l[0]) : `${l.length} disparadores`;
  }
  return t.type;
}

export function triggerTip(t: Trigger | null): string {
  if (!t) return "";
  if (t.type === "cron") return `cron ${(t as { schedule?: string }).schedule ?? ""}`;
  if (t.type === "group") return (t as { listeners: Trigger[] }).listeners.map(triggerText).join("\n");
  return triggerText(t);
}

const rtf = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
export function ago(ms: number, now = Date.now()): string {
  const s = Math.round((ms - now) / 1000);
  const a = Math.abs(s);
  if (a < 60) return rtf.format(Math.round(s), "second");
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return rtf.format(Math.round(s / (86400 * 30)), "month");
}

export const when = (ms: number) => new Date(ms).toLocaleString("es-AR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function duration(a: number, b?: number | null): string {
  if (!b) return "";
  const s = Math.max(0, Math.round((b - a) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
}
