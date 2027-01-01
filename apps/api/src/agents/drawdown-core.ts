export interface DrawdownCheckInput {
  killPct: number;
  walletBalanceUsdt: number;
  realized24hUsdt: number;
  unrealizedPnlUsdt: number;
}

export interface DrawdownCheckResult {
  enabled: boolean;
  triggered: boolean;
  killPct: number;
  walletBalanceUsdt: number;
  net24hUsdt: number;
  loss24hUsdt: number;
  drawdownPct: number;
  limitUsdt: number;
  reason: string | null;
}

/**
 * Evaluate whether 24h loss (realized non-excluded + live unrealized) meets or exceeds Drawdown Kill %.
 * Setting killPct <= 0 disables the automatic circuit breaker.
 */
export function evaluateDailyDrawdown(input: DrawdownCheckInput): DrawdownCheckResult {
  const killPct = Number(input.killPct) || 0;
  const walletBalanceUsdt = Math.max(0, Number(input.walletBalanceUsdt) || 0);
  const realized24hUsdt = Number.isFinite(input.realized24hUsdt) ? input.realized24hUsdt : 0;
  const unrealizedPnlUsdt = Number.isFinite(input.unrealizedPnlUsdt) ? input.unrealizedPnlUsdt : 0;
  const net24hUsdt = realized24hUsdt + unrealizedPnlUsdt;
  const loss24hUsdt = net24hUsdt < 0 ? Math.abs(net24hUsdt) : 0;

  if (killPct <= 0 || walletBalanceUsdt <= 0) {
    return {
      enabled: killPct > 0,
      triggered: false,
      killPct,
      walletBalanceUsdt,
      net24hUsdt,
      loss24hUsdt,
      drawdownPct: 0,
      limitUsdt: 0,
      reason: null,
    };
  }

  const limitUsdt = walletBalanceUsdt * (killPct / 100);
  const drawdownPct = (loss24hUsdt / walletBalanceUsdt) * 100;
  const triggered = drawdownPct >= killPct - 1e-9;

  return {
    enabled: true,
    triggered,
    killPct,
    walletBalanceUsdt,
    net24hUsdt,
    loss24hUsdt,
    drawdownPct,
    limitUsdt,
    reason: triggered
      ? `24h loss -${loss24hUsdt.toFixed(2)} USDT (-${drawdownPct.toFixed(2)}%) reached ${killPct.toFixed(2)}% Drawdown Kill limit (-${limitUsdt.toFixed(2)} USDT on ${walletBalanceUsdt.toFixed(2)} USDT balance)`
      : null,
  };
}
