import { query } from "../db/client";
import {
  countRecentSymbolSlHits,
  formatLossLessonsPrompt,
  hasRecentSymbolSlCooldown,
  type SlLossLesson,
} from "./learnings-core";

export {
  countRecentSymbolSlHits,
  formatLossLessonsPrompt,
  hasRecentSymbolSlCooldown,
  type SlLossLesson,
};

export async function getRecentSlLessons(
  userId: string,
  days = 7,
  limit = 10
): Promise<SlLossLesson[]> {
  try {
    const rows = (await query(
      `SELECT symbol, market, side, entry_price, exit_price, sl_price, pnl, close_reason, closed_at, sr_note
       FROM positions
       WHERE user_id = $1
         AND status = 'closed'
         AND (close_reason = 'SL_HIT' OR COALESCE(pnl, 0) < 0)
         AND COALESCE(closed_at, opened_at) >= NOW() - ($2::int * INTERVAL '1 day')
       ORDER BY COALESCE(closed_at, opened_at) DESC
       LIMIT $3`,
      [userId, days, limit]
    )) as any[];

    return rows.map((r) => ({
      symbol: String(r.symbol),
      market: String(r.market ?? "SPOT"),
      side: String(r.side ?? "LONG"),
      entryPrice: Number(r.entry_price ?? 0),
      exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null,
      slPrice: r.sl_price !== null && r.sl_price !== undefined ? Number(r.sl_price) : null,
      pnl: Number(r.pnl ?? 0),
      closeReason: r.close_reason ? String(r.close_reason) : null,
      closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
      srNote: r.sr_note ? String(r.sr_note) : null,
    }));
  } catch {
    return [];
  }
}
