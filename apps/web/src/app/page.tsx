"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Loader2, Moon, Sun, TrendingDown, TrendingUp } from "lucide-react";
import { apiGet } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";

export default function Home() {
  const { user, loading: authLoading } = useAuth();
  const { isDark, palette, toggleTheme } = useTheme();
  const [coins, setCoins] = useState<any[]>([]);
  const [news, setNews] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiGet("/api/market/coins").catch(() => ({ coins: [] })),
      apiGet("/api/market/news").catch(() => ({ news: [] })),
    ])
      .then(([c, n]) => {
        if (!cancelled) {
          setCoins(c.coins || []);
          setNews(n.news || []);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-[100dvh]" style={{ backgroundColor: palette.bg }}>
      <div
        className="w-full max-w-[540px] mx-auto min-h-[100dvh] flex flex-col sm:border-x"
        style={{ backgroundColor: palette.bg, borderColor: palette.border }}
      >
        {/* Header */}
        <header
          className="sticky top-0 z-20 border-b px-3.5 py-2.5 flex items-center justify-between pt-[max(0.625rem,env(safe-area-inset-top))]"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-[9px] flex items-center justify-center text-white font-extrabold text-[11px]"
              style={{ backgroundColor: palette.primary }}
            >
              BT
            </div>
            <div>
              <div className="text-[16px] font-extrabold leading-tight" style={{ color: palette.text }}>
                Binance Trader
              </div>
              <div className="text-[10px] leading-tight" style={{ color: palette.textSubtle }}>
                Multi-agent crypto assistant
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light theme" : "Switch to black theme"}
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[12px] font-bold"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{isDark ? "Light" : "Black"}</span>
          </button>
        </header>

        <main className="flex-1 p-3.5 space-y-3 pb-10">
          {/* CTA Card */}
          <div
            className="rounded-[18px] border p-5 text-center space-y-3"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
          >
            <h1 className="text-[22px] font-extrabold tracking-tight" style={{ color: palette.text }}>
              Trade smarter on mobile
            </h1>
            <p className="text-[12px] leading-relaxed" style={{ color: palette.textSubtle }}>
              Live Spot &amp; Futures agent signals, Support/Resistance limit entries, isolated margin protection, and interactive Entry/TP/SL charts.
            </p>
            <button
              type="button"
              onClick={() => window.location.assign(user ? "/dashboard" : "/login")}
              disabled={authLoading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl py-3 text-[14px] font-extrabold text-white transition active:scale-[0.99]"
              style={{ backgroundColor: palette.primary }}
            >
              <span>{user ? "Open Dashboard" : "Sign in with Google"}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Market Snapshot */}
          <div
            className="rounded-[18px] border p-3.5 space-y-2.5"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-extrabold" style={{ color: palette.text }}>
                Top Coins
              </h2>
              <span className="text-[11px]" style={{ color: palette.textSubtle }}>
                24h change
              </span>
            </div>

            {loading ? (
              <div className="flex justify-center py-6">
                <Loader2 className="w-5 h-5 animate-spin" style={{ color: palette.primary }} />
              </div>
            ) : coins.length === 0 ? (
              <p className="text-[12px] text-center py-4" style={{ color: palette.textSubtle }}>
                Market feed unavailable
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {coins.slice(0, 8).map((c: any) => {
                  const pct = Number(c.priceChangePercent ?? c.change24h ?? 0);
                  const up = pct >= 0;
                  return (
                    <div
                      key={c.symbol}
                      className="rounded-xl border p-2.5 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[12px] font-extrabold truncate" style={{ color: palette.text }}>
                          {c.symbol}
                        </span>
                        <span
                          className="inline-flex items-center gap-0.5 text-[10px] font-bold shrink-0"
                          style={{ color: up ? palette.success : palette.danger }}
                        >
                          {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                          {up ? "+" : ""}
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="text-[12px] font-mono font-bold mt-1 truncate" style={{ color: palette.textMuted }}>
                        ${Number(c.price ?? c.lastPrice ?? 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Latest News */}
          {news.length > 0 && (
            <div
              className="rounded-[18px] border p-3.5 space-y-2"
              style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            >
              <h2 className="text-[15px] font-extrabold" style={{ color: palette.text }}>
                Market News
              </h2>
              <div className="space-y-2">
                {news.slice(0, 5).map((item: any, idx: number) => (
                  <a
                    key={idx}
                    href={item.url || item.link || "#"}
                    target="_blank"
                    rel="noreferrer"
                    className="block rounded-xl border p-2.5 transition"
                    style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                  >
                    <div className="text-[12px] font-semibold leading-snug" style={{ color: palette.text }}>
                      {item.title}
                    </div>
                    {item.source && (
                      <div className="text-[10px] mt-1" style={{ color: palette.textSubtle }}>
                        {item.source}
                      </div>
                    )}
                  </a>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
