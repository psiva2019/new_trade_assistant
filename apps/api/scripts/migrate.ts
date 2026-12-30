import { migrate } from "drizzle-orm/neon-http";
import { Pool } from "pg";
import * as schema from "../src/db/schema";

const DATABASE_URL = "postgresql://trader:trader@127.0.0.1:5432/trader";

const pool = new Pool({
  connectionString: DATABASE_URL,
});

async function main() {
  const client = await pool.connect();
  try {
    // Create tables manually
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        google_sub TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        name TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL UNIQUE,
        binance_api_key_enc TEXT NOT NULL,
        binance_api_secret_enc TEXT NOT NULL,
        binance_mode VARCHAR(10) NOT NULL DEFAULT 'SPOT',
        testnet BOOLEAN NOT NULL DEFAULT true,
        ai_base_url TEXT,
        ai_model TEXT,
        ai_api_key_enc TEXT,
        ai_temperature VARCHAR(10) NOT NULL DEFAULT '0.70',
        risk_max_allocation_pct VARCHAR(10) NOT NULL DEFAULT '10.00',
        risk_max_open_positions INTEGER NOT NULL DEFAULT 5,
        risk_max_leverage INTEGER NOT NULL DEFAULT 5,
        risk_daily_drawdown_kill_pct VARCHAR(10) NOT NULL DEFAULT '5.00',
        risk_sl_pct VARCHAR(10) NOT NULL DEFAULT '2.00',
        risk_tp_pct VARCHAR(10) NOT NULL DEFAULT '4.00',
        paused BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS decision_traces (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        symbol TEXT NOT NULL,
        side VARCHAR(10) NOT NULL,
        agent VARCHAR(20) NOT NULL,
        confidence VARCHAR(10) NOT NULL,
        reasoning TEXT NOT NULL,
        executed BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS positions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        symbol TEXT NOT NULL,
        side VARCHAR(10) NOT NULL,
        entry_price NUMERIC(20,8) NOT NULL,
        quantity NUMERIC(20,8) NOT NULL,
        leverage INTEGER NOT NULL DEFAULT 1,
        sl_price NUMERIC(20,8),
        tp_price NUMERIC(20,8),
        status VARCHAR(20) NOT NULL DEFAULT 'open',
        pnl NUMERIC(20,8) NOT NULL DEFAULT '0',
        opened_at TIMESTAMP DEFAULT NOW(),
        closed_at TIMESTAMP
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        exchange_order_id TEXT,
        symbol TEXT NOT NULL,
        side VARCHAR(10) NOT NULL,
        type VARCHAR(20) NOT NULL,
        price NUMERIC(20,8),
        quantity NUMERIC(20,8) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'NEW',
        filled_qty NUMERIC(20,8) NOT NULL DEFAULT '0',
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS reports (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        period_start TIMESTAMP NOT NULL,
        period_end TIMESTAMP NOT NULL,
        balance NUMERIC(20,8) NOT NULL,
        pnl_4h NUMERIC(20,8) NOT NULL,
        open_positions INTEGER NOT NULL DEFAULT 0,
        watchlist JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    console.log("All tables created successfully");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
