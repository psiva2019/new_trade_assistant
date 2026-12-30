export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4">
      <h1 className="text-3xl font-bold">Binance Trader</h1>
      <p className="mt-4 text-muted-foreground">Multi-agent crypto analyzer & trading platform</p>
      <nav className="mt-8 flex gap-4">
        <a href="/settings" className="px-4 py-2 border rounded">Settings</a>
        <a href="/dashboard" className="px-4 py-2 border rounded">Dashboard</a>
      </nav>
    </main>
  );
}
