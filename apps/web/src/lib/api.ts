const API_URL = process.env.NEXT_PUBLIC_API_URL || "https://h7nda-3000.aiccloud.online";

function authHeaders() {
  let token = "";
  try {
    token = typeof window !== "undefined" ? localStorage.getItem("token") || "" : "";
  } catch {
    token = "";
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

let redirectingToLogin = false;

function handleUnauthorized() {
  removeToken();
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  if (path !== "/login" && !redirectingToLogin) {
    redirectingToLogin = true;
    window.location.replace("/login?expired=1");
  }
}

async function responseError(res: Response) {
  const body = await res.text();
  if (!body) return new Error(`HTTP ${res.status}`);

  try {
    const data = JSON.parse(body) as { error?: unknown; message?: unknown };
    if (typeof data.error === "string") return new Error(data.error);
    if (typeof data.message === "string") return new Error(data.message);
  } catch {
    return new Error(body);
  }

  return new Error(body);
}

async function handleResponse(res: Response, hadToken: boolean) {
  if (res.status === 401) {
    const path = typeof window !== "undefined" ? window.location.pathname : "";
    if (hadToken || path === "/dashboard" || path === "/settings") {
      handleUnauthorized();
      throw new Error("Session expired. Redirecting to sign in...");
    }
  }
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function apiGet(path: string) {
  const headers = authHeaders();
  const res = await fetch(`${API_URL}${path}`, { headers });
  return handleResponse(res, Boolean(headers.Authorization));
}

export async function apiPost(path: string, body: unknown) {
  const headers = authHeaders();
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return handleResponse(res, Boolean(headers.Authorization));
}

export async function apiPut(path: string, body: unknown) {
  const headers = authHeaders();
  const res = await fetch(`${API_URL}${path}`, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  return handleResponse(res, Boolean(headers.Authorization));
}

export async function apiPatch(path: string, body: unknown) {
  const headers = authHeaders();
  const res = await fetch(`${API_URL}${path}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
  return handleResponse(res, Boolean(headers.Authorization));
}

export async function apiDelete(path: string) {
  const headers = authHeaders();
  const res = await fetch(`${API_URL}${path}`, { headers, method: "DELETE" });
  return handleResponse(res, Boolean(headers.Authorization));
}

export function getToken() {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem("token");
  } catch {
    return null;
  }
}

export function setToken(token: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("token", token);
  } catch {
    // ignore
  }
}

export function removeToken() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem("token");
  } catch {
    // ignore
  }
}

export { API_URL };
