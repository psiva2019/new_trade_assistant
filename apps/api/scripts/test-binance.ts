/**
 * Direct Binance API connectivity test.
 * Usage: npx tsx scripts/test-binance.ts
 * Loads keys from ../../.env (root). Tests live + testnet: ping, time, klines, signed account.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "../../../.env");

if (fs.existsSync(envPath)) {
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  }
}

type Mode = "live" | "testnet";

async function main() {
  const { BinanceClient } = await import("../src/binance/client");

  type Status = "ok" | "auth" | "net";

  async function testMode(mode: Mode): Promise<Status> {
    const testnet = mode === "testnet";
    const client = BinanceClient.fromEnv(testnet);
    console.log(`\n========== ${mode.toUpperCase()} ==========`);

    // 1. Public ping
    try {
      await client.ping();
      console.log(`[OK]  ping`);
    } catch (e: any) {
      console.log(`[FAIL] ping: ${e.message}`);
      return "net";
    }

    // 2. Server time
    try {
      const t = await client.serverTime();
      const drift = t.serverTime - Date.now();
      console.log(`[OK]  serverTime=${t.serverTime} (local drift ${drift} ms)`);
    } catch (e: any) {
      console.log(`[FAIL] serverTime: ${e.message}`);
    }

    // 3. Public klines
    try {
      const raw = await client.klines("BTCUSDT", "1h", 3);
      const last = raw[raw.length - 1];
      console.log(`[OK]  klines BTCUSDT 1h: ${raw.length} candles, last close=${last[4]}`);
    } catch (e: any) {
      console.log(`[FAIL] klines: ${e.message}`);
    }

    // 4. Signed account call
    try {
      const acc = await client.account();
      const nonzero = (acc.balances || []).filter(
        (b: any) => Number(b.free) > 0 || Number(b.locked) > 0
      );
      console.log(
        `[OK]  account: type=${acc.accountType} canTrade=${acc.canTrade} canWithdraw=${acc.canWithdraw} nonzeroBalances=${nonzero.length}`
      );
      for (const b of nonzero.slice(0, 5)) {
        console.log(`      ${b.asset}: free=${b.free} locked=${b.locked}`);
      }

      // Authoritative per-key permission check (mainnet only; not exposed on testnet)
      if (testnet) {
        console.log(`[INFO] testnet does not expose apiRestrictions; skipping key permission check.`);
      } else {
        try {
          const perm = await client.apiRestrictions();
          console.log(
            `      key permissions: ipRestrict=${perm.ipRestrict} enableReading=${perm.enableReading} enableWithdrawals=${perm.enableWithdrawals} enableSpotAndMarginTrading=${perm.enableSpotAndMarginTrading} enableFutures=${perm.enableFutures} enableMargin=${perm.enableMargin}`
          );
          if (perm.enableWithdrawals === true) {
            console.log(`[WARN] API key has WITHDRAWALS enabled — disable "Enable Withdrawals" on Binance!`);
          }
          if (perm.permitsUniversalTransfer === true || perm.enableInternalTransfer === true) {
            console.log(`[WARN] API key has TRANSFER permissions enabled — disable on Binance!`);
          }
          if (perm.ipRestrict !== true) {
            console.log(`[WARN] API key has NO IP restriction — restrict it to your VPS IP on Binance!`);
          }
          console.log(
            `[INFO] account.canWithdraw=${acc.canWithdraw} is ACCOUNT-level (not per-key); use enableWithdrawals above.`
          );
        } catch (e: any) {
          console.log(`[WARN] could not read apiRestrictions: ${e.message}`);
        }
      }
      return "ok";
    } catch (e: any) {
      console.log(`[FAIL] account: ${e.message}`);
      return "auth";
    }
  }

  const live = await testMode("live");
  const testnet = await testMode("testnet");

  const label = (s: Status) =>
    s === "ok" ? "OK" : s === "net" ? "NETWORK ERROR (could not connect — check internet/VPN/firewall)" : "KEYS REJECTED (check key/secret, IP whitelist, permissions)";

  console.log(`\n========== SUMMARY ==========`);
  console.log(`live    authenticated: ${label(live)}`);
  console.log(`testnet authenticated: ${label(testnet)}`);
  const okModes = [
    live === "ok" ? "LIVE" : null,
    testnet === "ok" ? "TESTNET" : null,
  ].filter(Boolean);
  console.log(
    okModes.length
      ? `\nKeys match: ${okModes.join(" + ")}`
      : `\nNo environment authenticated. See per-mode lines above for why.`
  );
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
