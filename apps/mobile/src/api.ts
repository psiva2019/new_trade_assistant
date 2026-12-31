import * as SecureStore from "expo-secure-store";

export const DEFAULT_API_URL = "https://h7nda-3000.aiccloud.online";

const TOKEN_KEY = "bt_jwt_token";
const API_URL_KEY = "bt_api_url";
const THEME_KEY = "bt_theme";
const FACE_ID_KEY = "bt_face_id_enabled";

let cachedToken: string | null = null;
let cachedApiUrl: string = DEFAULT_API_URL;

export async function loadClientPrefs() {
  const [token, url, theme, faceId] = await Promise.all([
    SecureStore.getItemAsync(TOKEN_KEY),
    SecureStore.getItemAsync(API_URL_KEY),
    SecureStore.getItemAsync(THEME_KEY),
    SecureStore.getItemAsync(FACE_ID_KEY),
  ]);
  cachedToken = token;
  if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
    cachedApiUrl = url.replace(/\/+$/, "");
  } else {
    cachedApiUrl = DEFAULT_API_URL;
  }
  return {
    token: cachedToken,
    apiUrl: cachedApiUrl,
    theme: theme === "light" ? ("light" as const) : ("black" as const),
    faceIdEnabled: faceId === "true",
  };
}

export function getApiUrl() {
  return cachedApiUrl;
}

export async function setApiUrl(url: string) {
  const cleaned = url.trim().replace(/\/+$/, "") || DEFAULT_API_URL;
  cachedApiUrl = cleaned;
  await SecureStore.setItemAsync(API_URL_KEY, cleaned);
  return cleaned;
}

export async function setToken(token: string) {
  cachedToken = token.trim();
  await SecureStore.setItemAsync(TOKEN_KEY, cachedToken);
}

export async function clearToken() {
  cachedToken = null;
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export async function saveThemePref(mode: "black" | "light") {
  await SecureStore.setItemAsync(THEME_KEY, mode);
}

export async function saveFaceIdPref(enabled: boolean) {
  await SecureStore.setItemAsync(FACE_ID_KEY, enabled ? "true" : "false");
}

function buildHeaders(hasBody = false) {
  const headers: Record<string, string> = {};
  if (hasBody) headers["Content-Type"] = "application/json";
  if (cachedToken) headers.Authorization = `Bearer ${cachedToken}`;
  return headers;
}

async function parseError(res: Response) {
  const text = await res.text();
  if (!text) return new Error(`HTTP ${res.status}`);
  try {
    const json = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof json.error === "string") return new Error(json.error);
    if (typeof json.message === "string") return new Error(json.message);
  } catch {
    // plain text error
  }
  return new Error(text.slice(0, 180));
}

export async function apiGet<T = any>(path: string): Promise<T> {
  const res = await fetch(`${cachedApiUrl}${path}`, { headers: buildHeaders(false) });
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

export async function apiPost<T = any>(path: string, body?: unknown): Promise<T> {
  const hasBody = body !== undefined;
  const res = await fetch(`${cachedApiUrl}${path}`, {
    method: "POST",
    headers: buildHeaders(hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

export async function apiPut<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${cachedApiUrl}${path}`, {
    method: "PUT",
    headers: buildHeaders(true),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

export async function apiDelete<T = any>(path: string): Promise<T> {
  const res = await fetch(`${cachedApiUrl}${path}`, {
    method: "DELETE",
    headers: buildHeaders(),
  });
  if (!res.ok) throw await parseError(res);
  return res.json() as Promise<T>;
}

export async function exchangeGoogleToken(credential: string) {
  const data = await apiPost<{ token: string; user: { id: string; email: string; name?: string } }>(
    "/api/auth/google",
    { credential }
  );
  await setToken(data.token);
  return data;
}

export async function redeemPairCode(code: string) {
  const data = await apiPost<{ token: string; user: { id: string; email: string; name?: string } }>(
    "/api/auth/pair",
    { code: code.trim() }
  );
  await setToken(data.token);
  return data;
}
