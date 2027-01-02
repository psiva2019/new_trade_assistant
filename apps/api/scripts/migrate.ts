import { migrate } from "drizzle-orm/neon-http";
import { Pool } from "pg";
import * as schema from "../src/db/schema";

const DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://trader:trader@127.0.0.1:5432/trader";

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
        role VARCHAR(16) NOT NULL DEFAULT 'user',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS role VARCHAR(16) NOT NULL DEFAULT 'user';
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL UNIQUE,
        binance_api_key_enc TEXT NOT NULL,
        binance_api_secret_enc TEXT NOT NULL,
        binance_futures_api_key_enc TEXT,
        binance_futures_api_secret_enc TEXT,
        binance_mode VARCHAR(10) NOT NULL DEFAULT 'SPOT',
        testnet BOOLEAN NOT NULL DEFAULT true,
        ai_base_url TEXT,
        ai_model TEXT,
        ai_fallback_model TEXT,
        ai_api_key_enc TEXT,
        ai_temperature VARCHAR(10) NOT NULL DEFAULT '0.70',
        risk_max_allocation_pct VARCHAR(10) NOT NULL DEFAULT '10.00',
        risk_max_open_positions INTEGER NOT NULL DEFAULT 5,
        risk_max_leverage INTEGER NOT NULL DEFAULT 5,
        risk_daily_drawdown_kill_pct VARCHAR(10) NOT NULL DEFAULT '5.00',
        risk_sl_pct VARCHAR(10) NOT NULL DEFAULT '2.00',
        risk_tp_pct VARCHAR(10) NOT NULL DEFAULT '4.00',
        auto_pick_enabled BOOLEAN NOT NULL DEFAULT false,
        auto_pick_interval_mins INTEGER NOT NULL DEFAULT 10,
        auto_pick_last_run_at TIMESTAMP,
        expo_push_token TEXT,
        ntfy_topic TEXT,
        paused BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS ai_fallback_model TEXT;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS binance_futures_api_key_enc TEXT;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS binance_futures_api_secret_enc TEXT;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS auto_pick_enabled BOOLEAN NOT NULL DEFAULT false;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS auto_pick_interval_mins INTEGER NOT NULL DEFAULT 10;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS auto_pick_last_run_at TIMESTAMP;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS expo_push_token TEXT;
    `);

    await client.query(`
      ALTER TABLE user_settings
      ADD COLUMN IF NOT EXISTS ntfy_topic TEXT;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS decision_traces (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        run_id UUID,
        symbol TEXT NOT NULL,
        side VARCHAR(10) NOT NULL,
        agent VARCHAR(20) NOT NULL,
        confidence VARCHAR(10) NOT NULL,
        reasoning TEXT NOT NULL,
        model TEXT,
        prompt TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        thought_tokens INTEGER,
        total_tokens INTEGER,
        cost_usd NUMERIC(12,8),
        latency_ms INTEGER,
        executed BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE decision_traces
      ADD COLUMN IF NOT EXISTS run_id UUID;
    `);

    await client.query(`
      ALTER TABLE decision_traces
      ADD COLUMN IF NOT EXISTS model TEXT;
    `);

    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS prompt TEXT;`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS input_tokens INTEGER;`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS output_tokens INTEGER;`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS thought_tokens INTEGER;`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS total_tokens INTEGER;`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(12,8);`);
    await client.query(`ALTER TABLE decision_traces ADD COLUMN IF NOT EXISTS latency_ms INTEGER;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS positions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        market VARCHAR(10) NOT NULL DEFAULT 'SPOT',
        symbol TEXT NOT NULL,
        side VARCHAR(10) NOT NULL,
        entry_price NUMERIC(20,8) NOT NULL,
        quantity NUMERIC(20,8) NOT NULL,
        leverage INTEGER NOT NULL DEFAULT 1,
        sl_price NUMERIC(20,8),
        tp_price NUMERIC(20,8),
        status VARCHAR(20) NOT NULL DEFAULT 'open',
        entry_order_id TEXT,
        margin_type VARCHAR(16),
        sl_placed BOOLEAN NOT NULL DEFAULT false,
        tp_placed BOOLEAN NOT NULL DEFAULT false,
        sl_order_id TEXT,
        tp_order_id TEXT,
        protection_error TEXT,
        sr_note TEXT,
        pnl NUMERIC(20,8) NOT NULL DEFAULT '0',
        opened_at TIMESTAMP DEFAULT NOW(),
        closed_at TIMESTAMP
      );
    `);

    await client.query(`
      ALTER TABLE positions
      ADD COLUMN IF NOT EXISTS market VARCHAR(10) NOT NULL DEFAULT 'SPOT';
    `);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS entry_order_id TEXT;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS entry_run_id UUID;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS margin_type VARCHAR(16);`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS sl_placed BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS tp_placed BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS sl_order_id TEXT;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS tp_order_id TEXT;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS protection_error TEXT;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS sr_note TEXT;`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS exit_price NUMERIC(20,8);`);
    await client.query(`ALTER TABLE positions ADD COLUMN IF NOT EXISTS close_reason VARCHAR(30);`);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'positions' AND column_name = 'exclude_from_pnl'
        ) THEN
          ALTER TABLE positions ADD COLUMN exclude_from_pnl BOOLEAN NOT NULL DEFAULT false;
          -- Exclude pre-existing closed SL/loss trades from Final PnL baseline while preserving them as learnings in History
          UPDATE positions SET exclude_from_pnl = true WHERE status = 'closed' AND COALESCE(pnl, 0) < 0;
        END IF;
      END $$;
    `);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS pnl_baseline_at TIMESTAMP;`);
    await client.query(`
      UPDATE positions
      SET close_reason = CASE
        WHEN status = 'canceled' THEN 'CANCELED'
        WHEN COALESCE(pnl, 0) < 0 THEN 'SL_HIT'
        WHEN COALESCE(pnl, 0) > 0 THEN 'TP_HIT'
        ELSE 'CLOSED'
      END
      WHERE status IN ('closed', 'canceled') AND close_reason IS NULL;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        market VARCHAR(10) NOT NULL DEFAULT 'SPOT',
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
      ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS market VARCHAR(10) NOT NULL DEFAULT 'SPOT';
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

    await client.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) NOT NULL,
        event_type VARCHAR(30) NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        data JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMP DEFAULT NOW() NOT NULL
      );
    `);

    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_guard_enabled BOOLEAN NOT NULL DEFAULT true;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_monitor_enabled BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_notify_enabled BOOLEAN NOT NULL DEFAULT true;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_allocation_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_pre_buffer_mins INTEGER NOT NULL DEFAULT 15;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS event_post_window_mins INTEGER NOT NULL DEFAULT 30;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS market_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id),
        title TEXT NOT NULL,
        category VARCHAR(30) NOT NULL,
        impact VARCHAR(16) NOT NULL DEFAULT 'HIGH',
        source VARCHAR(20) NOT NULL DEFAULT 'manual',
        external_key TEXT UNIQUE,
        symbols JSONB NOT NULL DEFAULT '[]',
        notes TEXT,
        start_at TIMESTAMP NOT NULL,
        pre_buffer_mins INTEGER NOT NULL DEFAULT 15,
        post_window_mins INTEGER NOT NULL DEFAULT 30,
        enabled BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_event_overrides (
        user_id UUID REFERENCES users(id) ON DELETE CASCADE NOT NULL,
        event_id UUID REFERENCES market_events(id) ON DELETE CASCADE NOT NULL,
        enabled BOOLEAN NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL,
        PRIMARY KEY (user_id, event_id)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS event_monitor_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE NOT NULL,
        event_id UUID REFERENCES market_events(id) ON DELETE CASCADE NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'PRE_PAUSE',
        checks_count INTEGER NOT NULL DEFAULT 0,
        last_check_at TIMESTAMP,
        last_note TEXT,
        selected_symbol TEXT,
        selected_market VARCHAR(16),
        selected_side VARCHAR(10),
        trade_executed BOOLEAN NOT NULL DEFAULT false,
        position_id UUID,
        notified_start BOOLEAN NOT NULL DEFAULT false,
        notified_end BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL,
        UNIQUE (user_id, event_id)
      );
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_market_events_start_at ON market_events(start_at);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_event_monitor_runs_user_status ON event_monitor_runs(user_id, status);`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE NOT NULL,
        role VARCHAR(16) NOT NULL,
        content TEXT NOT NULL,
        input_mode VARCHAR(16) NOT NULL DEFAULT 'text',
        model TEXT,
        sources JSONB NOT NULL DEFAULT '[]',
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER,
        cost_usd NUMERIC(12,8),
        latency_ms INTEGER,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_chat_messages_user_created ON chat_messages(user_id, created_at DESC);`);

    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS nova_ai_base_url TEXT;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS nova_ai_model TEXT;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS nova_ai_fallback_model TEXT;`);
    await client.query(`ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS nova_ai_api_key_enc TEXT;`);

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
