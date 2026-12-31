"use client";

import { useState, useEffect } from "react";
import { ArrowRight, TrendingUp, TrendingDown, Coins, RefreshCw } from "lucide-react";
import { apiGet } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { GlossyCard } from "@/components/GlossyCard";
import { GlossyButton } from "@/components/GlossyButton";

const TOP_COINS = [
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT",
  "AVAXUSDT", "DOTUSDT", "LINKUSDT", "MATICUSDT", "LTCUSDT", "BCHUSDT", "ETCUSDT",
  "FILUSDT", "TRXUSDT", "EOSUSDT", "XLMUSDT", "ALGOUSDT", "ATOMUSDT",
];

export default function Home() {
  const { user } = useAuth();
  const [coins, setCoins] = useState<any[]>([]);
  const [news, setNews] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const [c, n] = await Promise.all([
          apiGet("/api/market/coins"),
          apiGet("/api/market/news"),
        ]);
        if (!cancelled) {
          setCoins(c.coins || []);
          setNews(n.news || []);
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const changeColor = (v: number) =>
    v >= 0 ? "text-emerald-600 bg-emerald-50" : "text-rose-600 bg-rose-50";

  const changeArrow = (v: number) => (v >= 0 ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-blue-50 to-indigo-100">
        <div className="flex flex-col items-center gap-3 animate-pulse">
          <div className="w-12 h-12 rounded-full bg-blue-200" />
          <div className="w-32 h-1 rounded-full bg-blue-200" />
          <div className="w-24 h-1 rounded-full bg-blue-200" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-indigo-50 to-blue-50">
      {/* Hero */}
      <div className="relative px-4 py-12 md:px-8 lg:px-12 max-w-7xl mx-auto">
        <div className="relative rounded-3xl overflow-hidden bg-white/60 backdrop-blur-xl border border-white/70 shadow-xl">
          <div className="absolute inset-0 bg-gradient-to-tr from-blue-500/10 to-indigo-500/10" />
          <div className="relative p-8 md:p-12 text-center">
            <h1 className="text-4xl md:text-6xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 mb-4 tracking-tight">
              Binance Trader
            </h1>
            <p className="text-lg text-gray-600 max-w-2xl mx-auto mb-8">
              World-class multi-agent crypto analysis. Top 25 coins heat map, live news, and agent intelligence — all in one glossy dashboard.
            </p>
            {user ? (
              <GlossyButton onClick={() => window.location.assign("/dashboard")}>
                Go to Dashboard <ArrowRight className="ml-2 w-4 h-4" />
              </GlossyButton>
            ) : (
              <GlossyButton onClick={() => window.location.assign("/login")}>
                Sign in with Google <ArrowRight className="ml-2 w-4 h-4" />
              </GlossyButton>
            )}
          </div>
        </div>
      </div>

      {/* Quick stats */}
      <div className="px-4 md:px-8 lg:px-12 max-w-7xl mx-auto mb-8">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <GlossyCard className="p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase">Market Cap</p>
                <p className="text-2xl font-bold text-gray-800">{coins.reduce((a, c) => a + (c.marketCap || 0), 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}</p>
              </div>
              <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-600">
                <Coins className="w-5 h-5" />
              </div>
            </div>
          </GlossyCard>
          <GlossyCard className="p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase">Coins Tracked</p>
                <p className="text-2xl font-bold text-gray-800">{coins.length}</p>
              </div>
              <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>
          </GlossyCard>
          <GlossyCard className="p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase">24h Gainers</p>
                <p className="text-2xl font-bold text-gray-800">{coins.filter((c) => (c.priceChange24h || 0) > 0).length}</p>
              </div>
              <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>
          </GlossyCard>
          <GlossyCard className="p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase">24h Losers</p>
                <p className="text-2xl font-bold text-gray-800">{coins.filter((c) => (c.priceChange24h || 0) < 0).length}</p>
              </div>
              <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center text-rose-600">
                <TrendingDown className="w-5 h-5" />
              </div>
            </div>
          </GlossyCard>
        </div>
      </div>

      {/* Heat map */}
      <div className="px-4 md:px-8 lg:px-12 max-w-7xl mx-auto mb-8">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Top 25 Coins Heat Map</h2>
            <p className="text-sm text-gray-500">24h price change by market cap</p>
          </div>
          <GlossyButton variant="ghost" onClick={() => window.location.reload()}>
            <RefreshCw className="w-4 h-4 mr-2" /> Refresh
          </GlossyButton>
        </div>
        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-4 text-rose-700 text-sm">
            {error}
          </div>
        )}
        <div className="rounded-3xl overflow-hidden border border-white/60 bg-white/70 backdrop-blur-xl shadow-sm">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-5 gap-3 p-4">
            {coins.map((c) => {
              const change = c.priceChange24h || 0;
              const intensity = Math.min(Math.abs(change) / 12, 1);
              const bg = change >= 0
                ? `bg-emerald-${Math.round(50 + intensity * 150)}`
                : `bg-rose-${Math.round(50 + intensity * 150)}`;
              return (
                <div key={c.id} className={`${bg} rounded-2xl p-4 text-center shadow-sm border border-white/40 transition-all hover:scale-105`}>
                  <div className="flex items-center justify-center gap-1 mb-1">
                    <img src={c.image} alt={c.symbol} className="w-6 h-6 rounded-full" />
                    <span className="text-xs font-bold text-gray-800">{c.symbol}</span>
                  </div>
                  <div className="text-xs text-gray-600 mb-2">${c.currentPrice?.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                  <div className={`font-bold text-sm ${changeColor(change)}`}>
                    {changeArrow(change)} {change.toFixed(2)}%
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* News */}
      <div className="px-4 md:px-8 lg:px-12 max-w-7xl mx-auto mb-12">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Crypto News</h2>
            <p className="text-sm text-gray-500">Latest market updates</p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {news.map((n) => (
            <GlossyCard key={n.id} className="p-4 h-full">
              <div className="flex items-center gap-3 mb-3">
                <img src={n.image} alt={n.symbol} className="w-8 h-8 rounded-full" />
                <span className="text-xs font-medium text-gray-500">{n.source}</span>
              </div>
              <h3 className="font-bold text-gray-800 mb-2">{n.title}</h3>
              <p className="text-sm text-gray-600 mb-3">{n.summary}</p>
              <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 hover:underline flex items-center gap-1">
                Read more <span className="w-3 h-3 text-gray-400">→</span>
              </a>
            </GlossyCard>
          ))}
        </div>
      </div>

      {/* Sign-in CTA for non-users */}
      {!user && (
        <div className="px-4 md:px-8 lg:px-12 max-w-7xl mx-auto mb-12">
          <GlossyCard className="p-8 text-center bg-gradient-to-b from-blue-500/5 to-indigo-500/5 border-blue-100">
            <h2 className="text-2xl font-bold text-gray-800 mb-3">Unlock agent intelligence</h2>
            <p className="text-gray-600 mb-6">
              Sign in with Google to access your personal dashboard, trading settings, and agent performance insights.
            </p>
            <GlossyButton onClick={() => window.location.assign("/login")}>
              Sign in with Google <ArrowRight className="ml-2 w-4 h-4" />
            </GlossyButton>
          </GlossyCard>
        </div>
      )}
    </div>
  );
}
