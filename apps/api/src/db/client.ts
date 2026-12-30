import { Pool } from "pg";
import { env } from "../config/env";

let pool: Pool | null = null;

export function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: env.DATABASE_URL });
  }
  return pool;
}

export async function query(text: string, params?: unknown[]) {
  return getPool().query(text, params).then((res) => res.rows);
}

export async function dbHealth() {
  try {
    await getPool().query("SELECT 1");
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
