export const num = (n) => Number(n || 0).toLocaleString("en-IN");
export const money = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
export const usd = (n, digits = 3) => `$${Number(n || 0).toFixed(digits)}`;
export const titleCase = (s) => String(s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export const initials = (name) => (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "?";
export const date = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
export const dateTime = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export function ago(d) {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return date(d);
}

export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60 ? `${s % 60}s` : ""}`.trim() : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const TX_LABEL = {
  topup: "Top-up",
  adjust: "Adjustment",
  welcome: "Welcome credits",
  tryon_photo: "Photo try-on (old)",
  tryon_video: "Live try-on",
  tryon_live: "Live try-on",
  purchase: "Bought online",
  refund: "Refund",
};
export const ROLE_LABEL = { org: "Organisation", admin: "Admin", super_admin: "Super Admin" };
