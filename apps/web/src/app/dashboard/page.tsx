"use client";

import { useState, useEffect } from "react";

interface Decision {
  id: string;
  symbol: string;
  side: string;
  agent: string;
  confidence: number;
  reasoning: string;
  executed: boolean;
  createdAt: string;
}

interface Position {
  id: string;
  symbol: string;
  side: string;
  entryPrice: number;
  quantity: number;
  leverage: number;
  slPrice: number | null;
  tpPrice: number | null;
  status: string;
  pnl: number;
  openedAt: string;
  closedAt: string | null;
}

interface Report {
  id: string;
  periodStart: string;
  periodEnd: string;
  balance: number;
  pnl4h: number;
  openPositions: number;
  watchlist: string[];
  createdAt: string;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "https://h7nda-3000.aiccloud.online";

function authHeaders() {
  return {
    Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
  };
}

async function fetchJson(path: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export default function Dashboard() {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const [d, p, r] = await Promise.all([
        fetchJson("/api/decisions?limit=50"),
        fetchJson("/api/positions?limit=50"),
        fetchJson("/api/reports?limit=20"),
      ]);
      setDecisions(d.decisions || []);
      setPositions(p.positions || []);
      setReports(r.reports || []);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const pnlColor = (v: number) => (v >= 0 ? "text-green-600" : "text-red-600");
  const sideColor = (s: string) => (s === "BUY" ? "text-green-600" : s === "SELL" ? "text-red-600" : "text-gray-600");
  const statusColor = (s: string) => (s === "open" ? "text-green-600" : "text-gray-600");

  const totalPnl = reports.reduce((a, b) => a + b.pnl4h, 0);

  return (
    <section className="min-h-screen bg-gray-50 py-6">
      <div className="max-w-7xl mx-auto px-4">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-800">Dashboard</h1>
            <p className="text-gray-600 text-sm">Binance Multi-Agent Trading Platform</p>
          </div>
          <button
            onClick={load}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Refresh
          </button>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-6 text-red-700 text-sm flex items-center gap-2">
            <span>⚠️</span>
            {error}
            <button onClick={load} className="ml-2 underline text-blue-600">Retry</button>
          </div>
        )}

        {/* Summary cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-2xl shadow-sm p-6 border border-gray-100">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wider">Open Positions</div>
            <div className="text-3xl font-bold text-gray-800 mt-2">{positions.length}</div>
          </div>
          <div className="bg-white rounded-2xl shadow-sm p-6 border border-gray-100">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total PnL (4h)</div>
            <div className={`text-3xl font-bold ${pnlColor(totalPnl)} mt-2`}>{totalPnl.toFixed(2)} USDT</div>
          </div>
          <div className="bg-white rounded-2xl shadow-sm p-6 border border-gray-100">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wider">Decisions (24h)</div>
            <div className="text-3xl font-bold text-gray-800 mt-2">{decisions.length}</div>
          </div>
          <div className="bg-white rounded-2xl shadow-sm p-6 border border-gray-100">
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wider">Latest Balance</div>
            <div className="text-3xl font-bold text-gray-800 mt-2">{reports[0]?.balance?.toFixed(2) ?? "—"} USDT</div>
          </div>
        </div>

        {/* Positions */}
        <div className="mb-6">
          <h2 className="text-lg font-bold text-gray-800 mb-3">Positions</h2>
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            {positions.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <p className="text-sm">No open positions</p>
              </div>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Side</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Entry</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Qty</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">SL</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">TP</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Status</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p) => (
                    <tr key={p.id} className="border-b border-gray-50/50 hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-800">{p.symbol}</td>
                      <td className="px-4 py-3 text-sm font-medium {sideColor(p.side)}">{p.side}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{p.entryPrice.toFixed(2)}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{p.quantity.toFixed(6)}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{p.slPrice !== null ? p.slPrice.toFixed(2) : "—"}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{p.tpPrice !== null ? p.tpPrice.toFixed(2) : "—"}</td>
                      <td className="px-4 py-3 text-sm font-medium {statusColor(p.status)}">{p.status}</td>
                      <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(p.pnl)}`}>{p.pnl.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Decision traces */}
        <div className="mb-6">
          <h2 className="text-lg font-bold text-gray-800 mb-3">Recent Decisions</h2>
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            {decisions.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <p className="text-sm">No decisions yet</p>
              </div>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Agent</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Side</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Conf.</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Executed</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Reasoning</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {decisions.map((d) => (
                    <tr key={d.id} className="border-b border-gray-50/50 hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-800">{d.symbol}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{d.agent}</td>
                      <td className="px-4 py-3 text-sm font-medium {sideColor(d.side)}">{d.side}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{d.confidence.toFixed(2)}</td>
                      <td className="px-4 py-3 text-sm">{d.executed ? "✅" : "—"}</td>
                      <td className="px-4 py-3 text-sm text-gray-600 max-w-[400px] truncate">{d.reasoning}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">{new Date(d.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Reports */}
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-3">4h Reports</h2>
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            {reports.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <p className="text-sm">No reports yet</p>
              </div>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Period</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Balance</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">PnL 4h</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Open Pos.</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Watchlist</th>
                    <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Generated</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((r) => (
                    <tr key={r.id} className="border-b border-gray-50/50 hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-800">{new Date(r.periodStart).toLocaleDateString()}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{r.balance.toFixed(2)} USDT</td>
                      <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(r.pnl4h)}`}>{r.pnl4h.toFixed(2)}</td>
                      <td className="px-4 py-3 text-sm text-gray-700">{r.openPositions}</td>
                      <td className="px-4 py-3 text-sm text-gray-600">{r.watchlist.join(", ")}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">{new Date(r.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
