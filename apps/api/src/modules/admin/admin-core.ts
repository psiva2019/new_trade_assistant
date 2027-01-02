export interface AdminEvalInput {
  email: string;
  dbRole: string | null | undefined;
  adminEmailsEnv: string | undefined;
  totalUsersCount: number;
  existingAdminsCount: number;
}

export interface AdminEvalResult {
  isAdmin: boolean;
  reason: "allowlist" | "role" | "single-owner-bootstrap" | "denied";
}

export function parseAdminEmailAllowlist(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Pure access evaluation for Admin Module:
 * 1. Explicit ADMIN_EMAILS allowlist match (case-insensitive)
 * 2. Database users.role === 'admin'
 * 3. Safe single-owner bootstrap: if no allowlist and no DB admin exist yet AND there is only 1 user
 */
export function evaluateAdminAccess(input: AdminEvalInput): AdminEvalResult {
  const email = (input.email || "").trim().toLowerCase();
  const allowlist = parseAdminEmailAllowlist(input.adminEmailsEnv);

  if (email && allowlist.has(email)) {
    return { isAdmin: true, reason: "allowlist" };
  }
  if ((input.dbRole || "").toLowerCase() === "admin") {
    return { isAdmin: true, reason: "role" };
  }
  if (allowlist.size === 0 && input.existingAdminsCount === 0 && input.totalUsersCount === 1) {
    return { isAdmin: true, reason: "single-owner-bootstrap" };
  }
  return { isAdmin: false, reason: "denied" };
}

export interface DiagnoseBlocker {
  code: string;
  severity: "critical" | "warn" | "ok";
  title: string;
  detail: string;
}

export interface DiagnoseInput {
  hours: number;
  paused: boolean;
  autoPickEnabled: boolean;
  autoPickIntervalMins: number;
  autoPickLastRunAt: string | null;
  openCount: number;
  pendingCount: number;
  maxOpenPositions: number;
  activeGuardEventTitle: string | null;
  drawdownTriggered: boolean;
  drawdownReason: string | null;
  hasBinanceKey: boolean;
  hasAiKey: boolean;
  recentTracesTotal: number;
  recentExecutedCount: number;
  recentSkippedCount: number;
  recentHoldCount: number;
  recentFailedJobsCount: number;
  nowMs?: number;
}

export function buildNoEntryDiagnosis(input: DiagnoseInput): {
  verdict: string;
  blockers: DiagnoseBlocker[];
} {
  const nowMs = input.nowMs ?? Date.now();
  const blockers: DiagnoseBlocker[] = [];

  if (input.paused) {
    blockers.push({
      code: "PAUSED",
      severity: "critical",
      title: "Trading is PAUSED",
      detail: input.drawdownTriggered
        ? `Paused — ${input.drawdownReason ?? "Drawdown Kill % limit was triggered."}`
        : "Kill-Switch is ON in user_settings (paused = true). Auto-Pick and all new entries are blocked until unpaused.",
    });
  }

  if (input.drawdownTriggered && !input.paused) {
    blockers.push({
      code: "DRAWDOWN_KILL",
      severity: "critical",
      title: "Drawdown Kill % reached",
      detail: input.drawdownReason ?? "24h loss limit exceeded.",
    });
  }

  if (!input.hasBinanceKey) {
    blockers.push({
      code: "MISSING_BINANCE_KEY",
      severity: "critical",
      title: "Binance API key missing",
      detail: "No encrypted Binance Spot API key configured for this user.",
    });
  }

  if (!input.hasAiKey) {
    blockers.push({
      code: "MISSING_AI_KEY",
      severity: "warn",
      title: "User AI API key not set",
      detail: "No per-user AI key saved; relies on server fallback AI env if configured.",
    });
  }

  if (!input.autoPickEnabled) {
    blockers.push({
      code: "AUTO_PICK_OFF",
      severity: "critical",
      title: "Auto-Pick Schedule is OFF",
      detail: "auto_pick_enabled = false, so entries only happen when you tap Analyze or Auto Pick manually.",
    });
  }

  const totalActive = input.openCount + input.pendingCount;
  if (totalActive >= input.maxOpenPositions) {
    blockers.push({
      code: "MAX_POSITIONS",
      severity: "critical",
      title: "Max open positions reached",
      detail: `${totalActive}/${input.maxOpenPositions} slots used (${input.openCount} open, ${input.pendingCount} pending). Auto-Pick waits until a position closes or cancels.`,
    });
  }

  if (input.activeGuardEventTitle) {
    blockers.push({
      code: "EVENT_GUARD",
      severity: "warn",
      title: "Event Guard active",
      detail: `Normal Auto-Pick is temporarily paused during HIGH-impact event "${input.activeGuardEventTitle}".`,
    });
  }

  if (input.autoPickEnabled && input.autoPickLastRunAt) {
    const minsAgo = Math.round((nowMs - new Date(input.autoPickLastRunAt).getTime()) / 60_000);
    if (minsAgo > Math.max(input.autoPickIntervalMins * 2.5, 30) && !input.paused && totalActive < input.maxOpenPositions) {
      blockers.push({
        code: "SCHEDULER_STALE",
        severity: "warn",
        title: "Auto-Pick run is overdue",
        detail: `Last scheduled run was ${minsAgo}m ago (interval ${input.autoPickIntervalMins}m). Check Redis/BullMQ worker status.`,
      });
    }
  }

  if (input.recentFailedJobsCount > 0) {
    blockers.push({
      code: "FAILED_JOBS",
      severity: "warn",
      title: `${input.recentFailedJobsCount} failed queue job(s)`,
      detail: "Check the Queues tab to inspect BullMQ worker error messages.",
    });
  }

  if (input.recentTracesTotal === 0) {
    blockers.push({
      code: "NO_TRACES",
      severity: "warn",
      title: `Zero decision traces in last ${input.hours}h`,
      detail: "No scanner/TA/Super runs fired during this window. Check Pause, Auto-Pick toggle, Event Guard, or worker health.",
    });
  } else if (input.recentExecutedCount === 0) {
    blockers.push({
      code: "ALL_FILTERED",
      severity: "ok",
      title: `Runs fired, but 0 executed in last ${input.hours}h`,
      detail: `${input.recentTracesTotal} traces recorded (${input.recentHoldCount} HOLD, ${input.recentSkippedCount} SKIPPED). Check Traces tab for exact reasons.`,
    });
  }

  const critical = blockers.find((b) => b.severity === "critical");
  const verdict = critical
    ? `Blocked by: ${critical.title}`
    : input.recentExecutedCount > 0
      ? `Healthy — ${input.recentExecutedCount} execution(s) recorded in last ${input.hours}h.`
      : blockers.length > 0
        ? blockers[0].title
        : `No hard blockers detected in last ${input.hours}h.`;

  return { verdict, blockers };
}
