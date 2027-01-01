import crypto from "node:crypto";
import { env } from "../config/env";

type Params = Record<string, string | number | boolean | undefined>;

export class BinanceClient {
  private baseURL: string;
  private futuresBaseURL: string;
  private apiKey?: string;
  private secret?: string;
  private futuresApiKey?: string;
  private futuresSecret?: string;
  private timeOffsetMs: number | null = null;
  private futuresTimeOffsetMs: number | null = null;
  public readonly testnet: boolean;

  constructor(
    apiKey?: string,
    secret?: string,
    testnet = true,
    futuresApiKey?: string,
    futuresSecret?: string
  ) {
    this.apiKey = apiKey;
    this.secret = secret;
    this.futuresApiKey = futuresApiKey;
    this.futuresSecret = futuresSecret;
    this.testnet = testnet;
    this.baseURL = testnet ? env.BINANCE_TESTNET_REST_URL : env.BINANCE_REST_URL;
    this.futuresBaseURL = testnet
      ? "https://testnet.binancefuture.com"
      : "https://fapi.binance.com";
  }

  static fromEnv(testnet = true) {
    if (testnet) {
      return new BinanceClient(
        env.BINANCE_TESTNET_API_KEY || env.BINANCE_API_KEY,
        env.BINANCE_TESTNET_API_SECRET || env.BINANCE_API_SECRET,
        true,
        env.BINANCE_TESTNET_FUTURES_API_KEY || env.BINANCE_FUTURES_API_KEY,
        env.BINANCE_TESTNET_FUTURES_API_SECRET || env.BINANCE_FUTURES_API_SECRET
      );
    }
    return new BinanceClient(
      env.BINANCE_API_KEY,
      env.BINANCE_API_SECRET,
      false,
      env.BINANCE_FUTURES_API_KEY,
      env.BINANCE_FUTURES_API_SECRET
    );
  }

  private headers(key?: string): Record<string, string> {
    const h: Record<string, string> = {};
    const k = key ?? this.apiKey;
    if (k) h["X-MBX-APIKEY"] = k;
    return h;
  }

  private sign(query: string, secret?: string): string {
    const s = secret ?? this.secret;
    if (!s) {
      throw new Error("BINANCE_API_SECRET is not set");
    }
    return crypto.createHmac("sha256", s).update(query).digest("hex");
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

  /** Public (unsigned) GET request against USD-M Futures REST API. */
  async futuresGet<T>(path: string, params?: Params): Promise<T> {
    const url = new URL(`${this.futuresBaseURL}${path}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    const res = await this.doFetch(url.toString(), {
      headers: this.headers(this.futuresApiKey || this.apiKey),
    });
    return this.parse<T>(res);
  }

  /** Signed USD-M Futures request against fapi.binance.com / testnet.binancefuture.com. */
  async signedFutures<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params?: Params
  ): Promise<T> {
    const fKey = this.futuresApiKey || this.apiKey;
    const fSecret = this.futuresSecret || this.secret;
    if (!fKey || !fSecret) {
      throw new Error("BINANCE_FUTURES_API_KEY / BINANCE_FUTURES_API_SECRET are not set");
    }
    const p: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) p[k] = String(v);
      }
    }
    if (this.futuresTimeOffsetMs === null) {
      try {
        const res = await this.doFetch(`${this.futuresBaseURL}/fapi/v1/time`, {
          headers: this.headers(fKey),
        });
        const t = await this.parse<{ serverTime: number }>(res);
        this.futuresTimeOffsetMs = t.serverTime - Date.now();
      } catch {
        this.futuresTimeOffsetMs = 0;
      }
    }
    if (!p.timestamp) p.timestamp = String(Date.now() + this.futuresTimeOffsetMs);
    if (!p.recvWindow) p.recvWindow = "5000";

    const query = new URLSearchParams(p).toString();
    const signature = this.sign(query, fSecret);
    const url = `${this.futuresBaseURL}${path}?${query}&signature=${signature}`;

    const res = await this.doFetch(url, { method, headers: this.headers(fKey) });
    return this.parse<T>(res);
  }

  async account() {
    return this.signed<any>("GET", "/api/v3/account");
  }

  async futuresBalance() {
    return this.signedFutures<any[]>("GET", "/fapi/v2/balance");
  }

  async futuresPositionRisk(symbol?: string) {
    return this.signedFutures<any[]>("GET", "/fapi/v2/positionRisk", symbol ? { symbol } : undefined);
  }

  async futuresPrice(symbol: string) {
    return this.futuresGet<{ symbol: string; price: string }>("/fapi/v1/ticker/price", { symbol });
  }

  async futuresExchangeInfo(symbol?: string) {
    const info = await this.futuresGet<any>("/fapi/v1/exchangeInfo");
    if (!symbol) return info;
    const list: any[] = Array.isArray(info?.symbols) ? info.symbols : [];
    return {
      ...info,
      symbols: list.filter((s) => s?.symbol === symbol),
    };
  }

  async futuresKlines(symbol: string, interval = "1h", limit = 100) {
    return this.futuresGet<unknown[][]>("/fapi/v1/klines", {
      symbol,
      interval,
      limit,
    });
  }

  async futuresSetMarginType(symbol: string, marginType: "ISOLATED" | "CROSSED") {
    return this.signedFutures<any>("POST", "/fapi/v1/marginType", {
      symbol,
      marginType,
    });
  }

  async futuresGetPositionMode(): Promise<{ dualSidePosition: boolean }> {
    const res = await this.signedFutures<{ dualSidePosition?: boolean | string }>(
      "GET",
      "/fapi/v1/positionSide/dual"
    );
    return { dualSidePosition: res?.dualSidePosition === true || res?.dualSidePosition === "true" };
  }

  async futuresSetLeverage(symbol: string, leverage: number) {
    return this.signedFutures<any>("POST", "/fapi/v1/leverage", {
      symbol,
      leverage: Math.max(1, Math.floor(leverage)),
    });
  }

  async futuresGetOrder(symbol: string, orderId: string | number) {
    return this.signedFutures<any>("GET", "/fapi/v1/order", { symbol, orderId: String(orderId) });
  }

  async futuresCancelOrder(symbol: string, orderId: string | number) {
    return this.signedFutures<any>("DELETE", "/fapi/v1/order", { symbol, orderId: String(orderId) });
  }

  async futuresOpenOrders(symbol?: string) {
    return this.signedFutures<any[]>("GET", "/fapi/v1/openOrders", symbol ? { symbol } : undefined);
  }

  async futuresOpenAlgoOrders(symbol?: string): Promise<any[]> {
    try {
      const res = await this.signedFutures<any>(
        "GET",
        "/fapi/v1/openAlgoOrders",
        symbol ? { symbol } : undefined
      );
      return Array.isArray(res) ? res : Array.isArray(res?.orders) ? res.orders : [];
    } catch (err: any) {
      if (/\(404\)/.test(String(err?.message ?? ""))) return [];
      throw err;
    }
  }

  async futuresPlaceOrder(
    symbol: string,
    side: "BUY" | "SELL",
    type: "MARKET" | "LIMIT" | "STOP_MARKET" | "TAKE_PROFIT_MARKET",
    quantity: string | undefined,
    opts?: {
      price?: string;
      stopPrice?: string;
      reduceOnly?: boolean;
      closePosition?: boolean;
      positionSide?: "LONG" | "SHORT";
      timeInForce?: string;
      workingType?: "MARK_PRICE" | "CONTRACT_PRICE";
    }
  ) {
    const params: Params = { symbol, side, type };
    if (opts?.positionSide) {
      params.positionSide = opts.positionSide;
    }
    if (opts?.closePosition) {
      params.closePosition = "true";
    } else if (quantity !== undefined) {
      params.quantity = quantity;
      if (opts?.reduceOnly && !opts?.positionSide) {
        params.reduceOnly = "true";
      }
    }
    if (type === "LIMIT") {
      params.price = opts?.price;
      params.timeInForce = opts?.timeInForce ?? "GTC";
    }
    if (type === "STOP_MARKET" || type === "TAKE_PROFIT_MARKET") {
      params.stopPrice = opts?.stopPrice;
      params.workingType = opts?.workingType ?? "MARK_PRICE";
    }
    return this.signedFutures<any>("POST", "/fapi/v1/order", params);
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

  /** Place a Spot OCO sell order (Take Profit + Stop Loss) for an open LONG position. */
  async placeSpotOcoOrder(
    symbol: string,
    quantity: string,
    tpPrice: string,
    slStopPrice: string,
    slLimitPrice: string
  ) {
    return this.signed<any>("POST", "/api/v3/orderList/oco", {
      symbol,
      side: "SELL",
      quantity,
      aboveType: "LIMIT_MAKER",
      abovePrice: tpPrice,
      belowType: "STOP_LOSS_LIMIT",
      belowStopPrice: slStopPrice,
      belowPrice: slLimitPrice,
      belowTimeInForce: "GTC",
    });
  }

  /** Cancel all open Spot orders (including active OCO order lists) for a symbol. */
  async cancelAllSpotOpenOrders(symbol: string) {
    return this.signed<any>("DELETE", "/api/v3/openOrders", { symbol });
  }

  async spotOpenOrders(symbol: string) {
    return this.signed<any[]>("GET", "/api/v3/openOrders", { symbol });
  }

  async spotGetOrder(symbol: string, orderId: string | number) {
    return this.signed<any>("GET", "/api/v3/order", { symbol, orderId: String(orderId) });
  }

  async spotCancelOrder(symbol: string, orderId: string | number) {
    return this.signed<any>("DELETE", "/api/v3/order", { symbol, orderId: String(orderId) });
  }

  async spotTickerPrice(symbol?: string) {
    if (symbol) {
      return this.get<{ symbol: string; price: string }>("/api/v3/ticker/price", { symbol });
    }
    return this.get<Array<{ symbol: string; price: string }>>("/api/v3/ticker/price");
  }

  async spotMyTrades(symbol: string, limit = 50, startTime?: number) {
    return this.signed<any[]>("GET", "/api/v3/myTrades", { symbol, limit, startTime });
  }

  async futuresUserTrades(symbol: string, limit = 50, startTime?: number) {
    return this.signedFutures<any[]>("GET", "/fapi/v1/userTrades", { symbol, limit, startTime });
  }

  async futuresIncome(params?: {
    symbol?: string;
    incomeType?: "REALIZED_PNL" | "FUNDING_FEE" | "COMMISSION" | "TRANSFER";
    startTime?: number;
    endTime?: number;
    limit?: number;
  }) {
    return this.signedFutures<
      Array<{
        symbol: string;
        incomeType: string;
        income: string;
        asset: string;
        time: number;
        tranId?: string;
        tradeId?: string;
      }>
    >("GET", "/fapi/v1/income", params);
  }

  /**
   * Place a USD-M Futures conditional SL/TP order via the Algo Order API (POST /fapi/v1/algoOrder).
   * Supports closePosition=true (recommended; mutually exclusive with quantity & reduceOnly)
   * and Hedge Mode positionSide (mutually exclusive with reduceOnly).
   * Falls back to legacy POST /fapi/v1/order only if the endpoint returns 404 (older testnet).
   */
  async futuresPlaceConditionalOrder(
    symbol: string,
    side: "BUY" | "SELL",
    type: "STOP_MARKET" | "TAKE_PROFIT_MARKET",
    quantity: string | undefined,
    triggerPrice: string,
    workingType: "MARK_PRICE" | "CONTRACT_PRICE" = "MARK_PRICE",
    opts?: { closePosition?: boolean; positionSide?: "LONG" | "SHORT" }
  ) {
    const params: Params = {
      algoType: "CONDITIONAL",
      symbol,
      side,
      type,
      triggerPrice,
      workingType,
    };
    if (opts?.positionSide) {
      params.positionSide = opts.positionSide;
    }
    if (opts?.closePosition) {
      params.closePosition = "true";
    } else if (quantity !== undefined) {
      params.quantity = quantity;
      if (!opts?.positionSide) {
        params.reduceOnly = "true";
      }
    }

    try {
      return await this.signedFutures<any>("POST", "/fapi/v1/algoOrder", params);
    } catch (err: any) {
      if (/\(404\)/.test(String(err?.message ?? ""))) {
        return this.futuresPlaceOrder(symbol, side, type, opts?.closePosition ? undefined : quantity, {
          stopPrice: triggerPrice,
          reduceOnly: !opts?.closePosition && !opts?.positionSide,
          closePosition: opts?.closePosition,
          positionSide: opts?.positionSide,
          workingType,
        });
      }
      throw err;
    }
  }

  /** Cancel all open USD-M Futures standard and conditional algo orders for a symbol. */
  async futuresCancelAllOpenOrders(symbol: string) {
    await Promise.allSettled([
      this.signedFutures<any>("DELETE", "/fapi/v1/algoOpenOrders", { symbol }),
      this.signedFutures<any>("DELETE", "/fapi/v1/allOpenOrders", { symbol }),
    ]);
  }
}
