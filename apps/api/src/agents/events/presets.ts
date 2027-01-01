import { query } from "../../db/client";
import { build2027PresetEvents } from "./presets-data";

export { build2027PresetEvents, type PresetEventDef } from "./presets-data";

export async function seedPresetEvents(): Promise<number> {
  const presets = build2027PresetEvents();
  let inserted = 0;
  for (const ev of presets) {
    const rows = (await query(
      `INSERT INTO market_events
         (user_id, title, category, impact, source, external_key, symbols, notes, start_at, pre_buffer_mins, post_window_mins, enabled)
       VALUES (NULL, $1, $2, $3, 'preset', $4, $5::jsonb, $6, $7, $8, $9, true)
       ON CONFLICT (external_key) DO NOTHING
       RETURNING id`,
      [
        ev.title,
        ev.category,
        ev.impact,
        ev.externalKey,
        JSON.stringify(ev.symbols),
        ev.notes,
        ev.startAtIso,
        ev.preBufferMins,
        ev.postWindowMins,
      ]
    )) as any[];
    if (rows.length > 0) inserted++;
  }
  return inserted;
}
