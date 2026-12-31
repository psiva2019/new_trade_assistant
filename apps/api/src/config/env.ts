import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.string().default("3000"),
  VPS_IPV4: z.string().optional(),
  MASTER_ENCRYPTION_KEY: z.string().min(32, "MASTER_ENCRYPTION_KEY must be at least 32 chars"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default("7d"),
  BINANCE_REST_URL: z.string().url().default("https://api.binance.com"),
  BINANCE_WS_URL: z.string().url().default("wss://stream.binance.com:9443"),
  BINANCE_TESTNET_REST_URL: z.string().url().default("https://testnet.binance.vision"),
  BINANCE_TESTNET_WS_URL: z.string().url().default("wss://testnet.binance.vision"),
  BINANCE_API_KEY: z.string().optional(),
  BINANCE_API_SECRET: z.string().optional(),
  BINANCE_TESTNET_API_KEY: z.string().optional(),
  BINANCE_TESTNET_API_SECRET: z.string().optional(),
  BINANCE_FUTURES_API_KEY: z.string().optional(),
  BINANCE_FUTURES_API_SECRET: z.string().optional(),
  BINANCE_TESTNET_FUTURES_API_KEY: z.string().optional(),
  BINANCE_TESTNET_FUTURES_API_SECRET: z.string().optional(),
  AI_BASE_URL: z.string().url().optional(),
  AI_MODEL: z.string().optional(),
  AI_FALLBACK_MODEL: z.string().optional(),
  AI_API_KEY: z.string().optional(),
  AI_TEMPERATURE: z.string().default("0.7"),
  CORS_ORIGINS: z.string().optional(),
});

export const env = envSchema.parse(process.env);
