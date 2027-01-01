// Thin fetch wrapper for the TryonInteraktv API. The admin token lives in localStorage (30-day JWT, revocable on the server).
const TOKEN_KEY = "drape-admin-token";
export const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN || "").replace(/\/+$/, "");

export const getToken = () => {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
};
export const setToken = (token) => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage blocked: the session lasts until reload */ }
};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (handler) => { onUnauthorized = handler; };

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== null && value !== "") search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
}

// path is relative to /api, e.g. "/admin/users".
export async function api(path, { method = "GET", body, params, form, timeout = 60000 } = {}) {
  const headers = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(`${API_ORIGIN}/api${path}${buildQuery(params)}`, { method, headers, body: payload, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") throw new ApiError("The server took too long to answer. It may be waking up; try again.", 0, "TIMEOUT");
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0, "OFFLINE");
  } finally {
    clearTimeout(timer);
  }
  const data = await response.json().catch(() => ({}));
  if ((response.status === 401 || data.code === "ACCOUNT_SUSPENDED") && token && !path.startsWith("/auth/login")) {
    setToken(null);
    onUnauthorized(data.error);
  }
  if (!response.ok) throw new ApiError(data.error || data.message || `Request failed (${response.status}).`, response.status, data.code);
  return data;
}

// Absolute URL for images served by the API (/api/images/:id) or external (Unsplash).
export const assetUrl = (path) => (!path ? "" : /^https?:\/\//.test(path) ? path : `${API_ORIGIN}${path}`);
