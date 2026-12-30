"use client";

import { useState, useEffect } from "react";

export default function Settings() {
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

  useEffect(() => {
    fetch(`${API_URL}/api/settings`, {
      headers: { Authorization: `Bearer ${localStorage.getItem("token") || ""}` },
    })
      .then((res) => res.json())
      .then((data) => {
        setSettings(data);
        setLoading(false);
      });
  }, [API_URL]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    await fetch(`${API_URL}/api/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
      },
      body: JSON.stringify(settings),
    });
    setSaving(false);
  };

  if (loading) return <div>Loading...</div>;

  return (
    <section className="max-w-2xl mx-auto p-6">
      <h1 className="text-2xl font-bold mb-4">Settings</h1>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4">
          <label className="flex flex-col gap-1">
            Binance API Key (Leave blank to keep current)
            <input
              className="border rounded p-2"
              type="text"
              placeholder={settings?.binanceApiKey || ""}
              onChange={(e) => setSettings({ ...settings, binanceApiKey: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            Binance API Secret (Leave blank to keep current)
            <input
              className="border rounded p-2"
              type="password"
              placeholder={settings?.binanceApiSecret || ""}
              onChange={(e) => setSettings({ ...settings, binanceApiSecret: e.target.value })}
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings?.testnet ?? true}
              onChange={(e) => setSettings({ ...settings, testnet: e.target.checked })}
            />{" "}
            Testnet
          </label>
        </div>
        <button className="px-4 py-2 bg-blue-600 text-white rounded" disabled={saving}>
          {saving ? "Saving..." : "Save"}
        </button>
      </form>
    </section>
  );
}
