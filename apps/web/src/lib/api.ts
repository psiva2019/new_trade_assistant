const API_URL = process.env.NEXT_PUBLIC_API_URL || "https://h7nda-3000.aiccloud.online";

function authHeaders() {
  let token = "";
  try {
    token = typeof window !== "undefined" ? localStorage.getItem("token") || "" : "";
  } catch {
    token = "";
  }
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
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

export async function apiGet(path: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: authHeaders() });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function apiPost(path: string, body: unknown) {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function apiPut(path: string, body: unknown) {
  const res = await fetch(`${API_URL}${path}`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function apiDelete(path: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: authHeaders(), method: "DELETE" });
  if (!res.ok) throw await responseError(res);
  return res.json();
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
