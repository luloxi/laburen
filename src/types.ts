/** Shared shapes between the sync script, the Worker and the UI. */
export type Trigger =
  | { type: "cron"; schedule: string; label?: string; tz?: string }
  | { type: "webhook"; label?: string }
  | { type: "other"; label?: string }
  | { type: "github"; repo?: string; events?: string[]; ciBranch?: string }
  | { type: "group"; listeners: Trigger[] }
  | { type: string; [k: string]: unknown };

export type Run = {
  id: string;
  trigger?: string;
  startedAt: number;
  finishedAt?: number | null;
  status: string;
  detail?: string;
  errorKind?: string;
};

export type Routine = {
  agentId: string;
  slug: string;
  name: string;
  prompt: string;
  trigger: Trigger | null;
  enabled: boolean;
  provenance?: string;
  createdAt?: number | null;
  lastRunAt?: number | null;
  /** "export": written by the bot itself (source of truth). "mirror": fallback file, may be stale. */
  source: "export" | "mirror";
  lastRun?: { status: string; at: number } | null;
  runs: Run[];
};

export type Bot = { id: string; name: string; description: string; avatar?: string | null; exportedAt: number | null };

export type Snapshot = { syncedAt: number; bots: Bot[]; routines: Routine[] };

export type Action = "pause" | "resume" | "update";

export type Pending = {
  id: string;
  agentId: string;
  routineSlug: string;
  action: Action;
  prompt?: string;
  at: number;
};

export type State = { snapshot: Snapshot | null; pending: Pending[]; webhook: boolean; email: string };
