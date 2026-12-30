import crypto from "node:crypto";
import { env } from "../config/env";

type Params = Record<string, string | number | boolean | undefined>;

export class BinanceClient {
  private baseURL: string;
  private apiKey?: string;
  private secret?: string;
  private timeOffsetMs: number | null = null;
  public readonly testnet: boolean;

  constructor(apiKey?: string, secret?: string, testnet = true) {
    this.apiKey = apiKey;
    this.secret = secret;
    this.testnet = testnet;
    this.baseURL = testnet ? env.BINANCE_TESTNET_REST_URL : env.BINANCE_REST_URL;
  }

  static fromEnv(testnet = true) {
    if (testnet) {
      return new BinanceClient(
        env.BINANCE_TESTNET_API_KEY || env.BINANCE_API_KEY,
        env.BINANCE_TESTNET_API_SECRET || env.BINANCE_API_SECRET,
        true
      );
    }
    return new BinanceClient(env.BINANCE_API_KEY, env.BINANCE_API_SECRET, false);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.apiKey) h["X-MBX-APIKEY"] = this.apiKey;
    return h;
  }

  private sign(query: string): string {
    if (!this.secret) {
      throw new Error("BINANCE_API_SECRET is not set");
    }
    return crypto.createHmac("sha256", this.secret).update(query).digest("hex");
  }

  private async doFetch(url: string, init?: RequestInit): Promise<Response> {
    let lastErr: any;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(15000),
        });
      } catch (err: any) {
        lastErr = err;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 500));
      }
    }
    const cause =
      lastErr?.cause?.code || lastErr?.cause?.message || lastErr?.name || lastErr?.message || "network error";
    throw new Error(`Binance network error: ${cause}`);
  }

  private async parse<T>(res: Response): Promise<T> {
    const text = await res.text();
    if (!res.ok) {
      let detail = text;
      try {
        const j = JSON.parse(text) as { code?: number; msg?: string };
        detail = `${j.code ?? res.status} ${j.msg ?? text}`;
      } catch {
        // keep raw text
      }
      throw new Error(`Binance API error (${res.status}): ${detail}`);
    }
    return text ? (JSON.parse(text) as T) : ({} as T);
  }

  /** Public (unsigned) GET request. */
  async get<T>(path: string, params?: Params): Promise<T> {
    const url = new URL(`${this.baseURL}${path}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    const res = await this.doFetch(url.toString(), { headers: this.headers() });
    return this.parse<T>(res);
  }

  /** Signed request: query string + timestamp/recvWindow + HMAC-SHA256 signature. */
  async signed<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params?: Params
  ): Promise<T> {
    if (!this.apiKey || !this.secret) {
      throw new Error("BINANCE_API_KEY / BINANCE_API_SECRET are not set");
    }
    const p: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) p[k] = String(v);
      }
    }
    if (this.timeOffsetMs === null) {
      try {
        const t = await this.serverTime();
        this.timeOffsetMs = t.serverTime - Date.now();
      } catch {
        this.timeOffsetMs = 0;
      }
    }
    if (!p.timestamp) p.timestamp = String(Date.now() + this.timeOffsetMs);
    if (!p.recvWindow) p.recvWindow = "5000";

    const query = new URLSearchParams(p).toString();
    const signature = this.sign(query);
    const url = `${this.baseURL}${path}?${query}&signature=${signature}`;

    const res = await this.doFetch(url, { method, headers: this.headers() });
    return this.parse<T>(res);
  }

  async ping() {
    return this.get<{}>("/api/v3/ping");
  }

  async serverTime() {
    return this.get<{ serverTime: number }>("/api/v3/time");
  }

  async klines(symbol: string, interval = "1h", limit = 100) {
    return this.get<unknown[][]>("/api/v3/klines", {
      symbol,
      interval,
      limit,
    });
  }

  async exchangeInfo(symbol?: string) {
    return this.get("/api/v3/exchangeInfo", symbol ? { symbol } : undefined);
  }

  async account() {
    return this.signed<any>("GET", "/api/v3/account");
  }

  /** Authoritative API-key permissions (withdrawals, trading, futures, IP restriction). */
  async apiRestrictions() {
    return this.signed<any>("GET", "/sapi/v1/account/apiRestrictions");
  }

  async placeOrder(
    symbol: string,
    side: "BUY" | "SELL",
    type: "MARKET" | "LIMIT",
    quantity: string,
    price?: string
  ) {
    const params: Params = { symbol, side, type, quantity };
    if (type === "LIMIT") {
      params.price = price;
      params.timeInForce = "GTC";
    }
    return this.signed<any>("POST", "/api/v3/order", params);
  }
}
