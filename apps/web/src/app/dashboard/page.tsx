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

function authHeaders() {
  return {
    Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
  };
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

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

  if (loading) return <div className="max-w-4xl mx-auto p-6">Loading...</div>;
  if (error) return (
    <div className="max-w-4xl mx-auto p-6">
      <div className="bg-red-50 border border-red-200 rounded p-4 text-red-700">{error}</div>
      <button onClick={load} className="mt-4 text-blue-600 underline">
        Retry
      </button>
    </div>
  );

  return (
    <section className="max-w-7xl mx-auto p-6">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <button onClick={load} className="px-3 py-1 border rounded text-sm hover:bg-gray-100">
          Refresh
        </button>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-sm text-gray-500">Open Positions</div>
          <div className="text-2xl font-semibold">{positions.length}</div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-sm text-gray-500">Total PnL (4h)</div>
          <div className={`text-2xl font-semibold ${pnlColor(reports.reduce((a, b) => a + b.pnl4h, 0))}`}>
            {reports.reduce((a, b) => a + b.pnl4h, 0).toFixed(2)} USDT
          </div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-sm text-gray-500">Decisions (24h)</div>
          <div className="text-2xl font-semibold">{decisions.length}</div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-sm text-gray-500">Latest Report</div>
          <div className="text-2xl font-semibold">{reports[0]?.balance?.toFixed(2) ?? "—"} USDT</div>
        </div>
      </div>

      {/* Positions */}
      <div className="mb-8">
        <h2 className="text-lg font-bold mb-3">Positions</h2>
        {positions.length === 0 ? (
          <div className="bg-white border rounded-lg p-4 text-gray-500">No open positions</div>
        ) : (
          <table className="w-full text-left border-collapse border border-gray-200">
            <thead>
              <tr className="bg-gray-50 border-b">
                <th className="p-3">Symbol</th>
                <th className="p-3">Side</th>
                <th className="p-3">Entry</th>
                <th className="p-3">Qty</th>
                <th className="p-3">SL</th>
                <th className="p-3">TP</th>
                <th className="p-3">Status</th>
                <th className={`p-3 font-semibold ${pnlColor(0)}`}>PnL</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <tr key={p.id} className="border-b">
                  <td className="p-3 font-medium">{p.symbol}</td>
                  <td className="p-3">{p.side}</td>
                  <td className="p-3">{p.entryPrice.toFixed(2)}</td>
                  <td className="p-3">{p.quantity.toFixed(6)}</td>
                  <td className="p-3">{p.slPrice !== null ? p.slPrice.toFixed(2) : "—"}</td>
                  <td className="p-3">{p.tpPrice !== null ? p.tpPrice.toFixed(2) : "—"}</td>
                  <td className="p-3">{p.status}</td>
                  <td className={`p-3 font-semibold ${pnlColor(p.pnl)}`}>{p.pnl.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Decision traces */}
      <div className="mb-8">
        <h2 className="text-lg font-bold mb-3">Recent Decisions</h2>
        {decisions.length === 0 ? (
          <div className="bg-white border rounded-lg p-4 text-gray-500">No decisions yet</div>
        ) : (
          <table className="w-full text-left border-collapse border border-gray-200">
            <thead>
              <tr className="bg-gray-50 border-b">
                <th className="p-3">Symbol</th>
                <th className="p-3">Agent</th>
                <th className="p-3">Side</th>
                <th className="p-3">Conf.</th>
                <th className="p-3">Executed</th>
                <th className="p-3">Reasoning</th>
                <th className="p-3">Time</th>
              </tr>
            </thead>
            <tbody>
              {decisions.map((d) => (
                <tr key={d.id} className="border-b">
                  <td className="p-3 font-medium">{d.symbol}</td>
                  <td className="p-3 text-sm">{d.agent}</td>
                  <td className="p-3">{d.side}</td>
                  <td className="p-3 text-sm">{d.confidence.toFixed(2)}</td>
                  <td className="p-3 text-sm">{d.executed ? "✅" : "—"}</td>
                  <td className="p-3 text-sm text-gray-700 max-w-[400px] truncate">{d.reasoning}</td>
                  <td className="p-3 text-xs text-gray-500">{new Date(d.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Reports */}
      <div>
        <h2 className="text-lg font-bold mb-3">4h Reports</h2>
        {reports.length === 0 ? (
          <div className="bg-white border rounded-lg p-4 text-gray-500">No reports yet</div>
        ) : (
          <table className="w-full text-left border-collapse border border-gray-200">
            <thead>
              <tr className="bg-gray-50 border-b">
                <th className="p-3">Period</th>
                <th className="p-3">Balance</th>
                <th className="p-3">PnL 4h</th>
                <th className="p-3">Open Pos.</th>
                <th className="p-3">Watchlist</th>
                <th className="p-3">Generated</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id} className="border-b">
                  <td className="p-3 font-medium">{new Date(r.periodStart).toLocaleString()}</td>
                  <td className="p-3">{r.balance.toFixed(2)} USDT</td>
                  <td className={`p-3 font-semibold ${pnlColor(r.pnl4h)}`}>{r.pnl4h.toFixed(2)}</td>
                  <td className="p-3">{r.openPositions}</td>
                  <td className="p-3 text-sm text-gray-600">{r.watchlist.join(", ")}</td>
                  <td className="p-3 text-xs text-gray-500">{new Date(r.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
