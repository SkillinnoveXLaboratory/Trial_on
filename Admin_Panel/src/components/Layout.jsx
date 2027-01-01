import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useApi } from "../lib/hooks";
import { api } from "../lib/api";
import { ROLE_LABEL } from "../lib/format";
import { Avatar, useToast } from "./ui";

export const NAV = [
  { title: "Main", items: [{ to: "/", label: "Dashboard", icon: "fa-solid fa-table-cells-large", end: true }] },
  {
    title: "Operations",
    items: [
      { to: "/users", label: "Users", icon: "fa-regular fa-user" },
      { to: "/credit-requests", label: "Credit requests", icon: "fa-regular fa-envelope", badge: "requests" },
      { to: "/jobs", label: "Try-on jobs", icon: "fa-solid fa-wand-magic-sparkles", badge: "failed" },
    ],
  },
  {
    title: "Catalogue",
    items: [
      { to: "/products", label: "Products", icon: "fa-solid fa-shirt" },
      { to: "/transactions", label: "Credit ledger", icon: "fa-regular fa-file-lines" },
      { to: "/payments", label: "Payments", icon: "fa-solid fa-indian-rupee-sign" },
    ],
  },
  {
    title: "Infrastructure",
    items: [
      { to: "/gpu", label: "GPU servers", icon: "fa-solid fa-microchip" },
      { to: "/settings", label: "Settings", icon: "fa-solid fa-gear" },
    ],
  },
  {
    title: "System",
    items: [
      { to: "/audit", label: "Audit log", icon: "fa-solid fa-clock-rotate-left" },
      { to: "/account", label: "My account", icon: "fa-solid fa-key" },
    ],
  },
];
const ALL = NAV.flatMap((s) => s.items);
const current = (path) => ALL.find((i) => (i.end ? path === i.to : path === i.to || path.startsWith(`${i.to}/`))) || ALL[0];

const COLLAPSE_KEY = "drape-admin-sidebar";
function readCollapsed() {
  try {
    const saved = localStorage.getItem(COLLAPSE_KEY);
    if (saved !== null) return saved === "1";
  } catch { /* ignore */ }
  return window.innerWidth < 1100;
}

// "Search /" row: searches users; "/" anywhere focuses it.
function SidebarSearch({ collapsed, onExpand }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const input = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || e.target.closest?.("input, textarea, select, [contenteditable=true]")) return;
      e.preventDefault();
      if (collapsed) onExpand();
      setTimeout(() => input.current?.focus(), 0);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [collapsed, onExpand]);
  if (collapsed) {
    return (
      <button type="button" onClick={onExpand} className="sidebar-item flex items-center justify-center h-9 rounded-lg text-ink-soft hover:bg-[#ebebed] hover:text-ink" title="Search users" aria-label="Search users">
        <i className="fa-solid fa-magnifying-glass text-[13px]" />
      </button>
    );
  }
  return (
    <form role="search" onSubmit={(e) => { e.preventDefault(); const v = q.trim(); if (v) navigate(`/users?q=${encodeURIComponent(v)}`); }} className="relative">
      <i className="fa-solid fa-magnifying-glass text-[12px] text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search users"
        className="w-full h-9 pl-9 pr-9 rounded-lg bg-transparent text-[14px] text-ink placeholder:text-ink-soft hover:bg-[#ebebed] focus:bg-white focus:ring-1 focus:ring-line-strong focus:outline-none" />
      <span className="kbd absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">/</span>
    </form>
  );
}

function Sidebar({ collapsed, onToggle, todo }) {
  const counts = Object.fromEntries((todo?.items || []).map((item) => [item.key, item.count]));
  return (
    <aside className={`sidebar ${collapsed ? "collapsed" : ""} w-[248px] min-w-[248px] bg-canvas flex flex-col flex-shrink-0 z-30 select-none`}>
      <div className="p-3 pb-2">
        <div className="flex items-center gap-2">
          <Link to="/" className={`flex-1 min-w-0 flex items-center gap-2.5 h-11 px-2 rounded-xl bg-white border border-line shadow-card hover:border-line-strong ${collapsed ? "justify-center px-0" : ""}`}>
            <div className="w-7 h-7 rounded-lg bg-ink flex items-center justify-center text-white flex-shrink-0"><i className="fa-solid fa-shirt text-[11px]" /></div>
            <span className="sidebar-text text-[15px] font-semibold text-ink tracking-[-0.01em] truncate">TryonInteraktv</span>
            <span className="sidebar-text ml-auto text-[10px] text-ink-faint pr-1 flex flex-col leading-[6px]"><i className="fa-solid fa-chevron-up" /><i className="fa-solid fa-chevron-down" /></span>
          </Link>
        </div>
      </div>
      <div className="px-3">
        <SidebarSearch collapsed={collapsed} onExpand={onToggle} />
      </div>
      <nav className="flex-1 overflow-y-auto px-3 pb-3">
        {NAV.map((section, i) => (
          <div key={section.title} className={i ? "pt-3 mt-3 border-t border-line" : "pt-3"}>
            <div className="space-y-0.5">
              {section.items.map((item) => (
                <NavLink
                  key={item.to} to={item.to} end={item.end} title={collapsed ? item.label : undefined}
                  className={({ isActive }) => `sidebar-item flex items-center justify-between h-9 px-2.5 rounded-lg transition-colors ${isActive ? "bg-[#ebebed] text-ink font-medium" : "text-ink-soft hover:bg-[#ebebed] hover:text-ink"}`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <i className={`${item.icon} text-[14px] w-4 text-center`} />
                    <span className="sidebar-text text-[14px] truncate">{item.label}</span>
                  </div>
                  {item.badge && counts[item.badge] > 0 && (
                    <span className={`sidebar-badge min-w-[20px] h-5 px-1.5 rounded-md text-[11px] font-semibold flex items-center justify-center ${item.badge === "failed" ? "bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-600/15" : "bg-ink text-white"}`}>{counts[item.badge]}</span>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <GpuCard collapsed={collapsed} />
      <button type="button" onClick={onToggle} className="mx-3 mb-3 h-8 rounded-lg text-[12px] text-ink-muted hover:text-ink hover:bg-[#ebebed] flex items-center justify-center gap-2" aria-label={collapsed ? "Expand menu" : "Collapse menu"}>
        <i className={`fa-solid ${collapsed ? "fa-angles-right" : "fa-angles-left"} text-[11px]`} /><span className="sidebar-text">Collapse</span>
      </button>
    </aside>
  );
}

// Live GPU card at the bottom of the sidebar (the "Upgrade" card in the reference).
function GpuCard({ collapsed }) {
  const q = useApi("/gpu/status", null, { refetchInterval: 20000 });
  const s = q.data?.state;
  const dot = { ready: "bg-emerald-500", busy: "bg-ink", starting: "bg-amber-500", off: "bg-ink-faint", switched_off: "bg-rose-500", unavailable: "bg-ink-faint" }[s] || "bg-ink-faint";
  const label = { ready: "GPU ready", busy: "All GPUs busy", starting: "GPU starting", off: "GPU sleeping", switched_off: "GPU switched off", unavailable: "GPU not set up" }[s] || "Checking GPU…";
  const text = s === "ready" ? `${q.data?.free || 1} free for live try-on` : s === "starting" ? "Setting up, customers wait meanwhile" : q.data?.queue ? `${q.data.queue} customer${q.data.queue > 1 ? "s" : ""} waiting` : "Starts on the next live try-on";
  if (collapsed) {
    return (
      <Link to="/gpu" title={label} className="mx-3 mb-2 h-10 rounded-lg bg-white border border-line flex items-center justify-center">
        <span className={`w-2.5 h-2.5 rounded-full ${dot} ${s === "starting" ? "pulse-dot" : ""}`} />
      </Link>
    );
  }
  return (
    <div className="mx-3 mb-2 p-4 rounded-xl bg-white border border-line shadow-card">
      <div className="icon-tile w-9 h-9 text-ink"><i className="fa-solid fa-microchip text-[14px]" /></div>
      <p className="text-[14px] font-semibold text-ink mt-3 flex items-center gap-2">{label}<span className={`w-2 h-2 rounded-full ${dot} ${s === "starting" ? "pulse-dot" : ""}`} /></p>
      <p className="text-[12px] text-ink-muted mt-0.5 leading-relaxed">{text}</p>
      <Link to="/gpu" className="btn-primary w-full mt-3">Manage GPUs</Link>
    </div>
  );
}

function useClickOutside(ref, onOutside) {
  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) onOutside(); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [ref, onOutside]);
}

function LastUpdated() {
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    const on = () => setAt(new Date());
    window.addEventListener("admin:refresh", on);
    const t = setInterval(on, 60000);
    return () => { window.removeEventListener("admin:refresh", on); clearInterval(t); };
  }, []);
  return <span className="hidden md:inline text-[13px] text-ink-muted">Last updated {at.toLocaleDateString("en-IN", { month: "short", day: "numeric" })}, {at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span>;
}

function TopBar({ todo, onRefresh }) {
  const { admin, signOut } = useAuth();
  const toast = useToast();
  const { pathname } = useLocation();
  const page = current(pathname);
  const [menu, setMenu] = useState(null);
  const bellRef = useRef(null);
  const profileRef = useRef(null);
  useClickOutside(bellRef, () => setMenu((m) => (m === "bell" ? null : m)));
  useClickOutside(profileRef, () => setMenu((m) => (m === "profile" ? null : m)));
  const logoutAll = async () => {
    try { await api("/auth/logout-all", { method: "POST" }); } catch (err) { toast(err.message, "error"); }
    signOut();
  };
  const iconBtn = "w-9 h-9 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-gray-100 transition-colors";

  return (
    <header className="h-14 flex items-center justify-between px-4 md:px-6 border-b border-line gap-3 flex-shrink-0">
      <div className="flex items-center gap-2.5 min-w-0 text-ink">
        <i className={`${page.icon} text-[14px]`} />
        <span className="text-[15px] font-medium truncate">{page.label}</span>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <LastUpdated />
        <button type="button" onClick={onRefresh} className={`${iconBtn} ml-2`} title="Refresh data" aria-label="Refresh data"><i className="fa-solid fa-rotate-right text-[13px]" /></button>
        <div className="relative" ref={bellRef}>
          <button type="button" onClick={() => setMenu(menu === "bell" ? null : "bell")} className={`${iconBtn} relative`} aria-label="Things to do">
            <i className="fa-regular fa-bell text-[14px]" />
            {todo?.total > 0 && <span className="absolute top-1 right-1 bg-[#e5484d] text-white text-[9px] font-bold min-w-[15px] h-[15px] px-1 rounded-full flex items-center justify-center ring-2 ring-white">{todo.total > 99 ? "99+" : todo.total}</span>}
          </button>
          {menu === "bell" && (
            <div className="absolute right-0 mt-2 w-72 bg-white border border-line rounded-xl shadow-pop py-2 z-40">
              <p className="px-4 pb-2 text-[12px] font-medium text-ink-muted border-b border-line">Needs attention</p>
              {(todo?.items || []).map((item) => (
                <Link key={item.key} to={item.to} onClick={() => setMenu(null)} className="flex items-center justify-between px-4 py-2.5 text-[13px] hover:bg-gray-50">
                  <span className="text-ink-soft">{item.label}</span>
                  <span className={`font-semibold ${item.count ? "text-ink" : "text-ink-faint"}`}>{item.count}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="relative pl-2 ml-1 border-l border-line" ref={profileRef}>
          <button type="button" onClick={() => setMenu(menu === "profile" ? null : "profile")} className="flex items-center gap-2.5 h-9 pl-1 pr-2 rounded-lg hover:bg-gray-100" aria-label="Account menu">
            <Avatar name={admin?.name} size="w-7 h-7" dark />
            <div className="hidden md:block text-left leading-tight">
              <p className="text-[13px] font-medium text-ink">{admin?.name}</p>
              <p className="text-[11px] text-ink-muted">{ROLE_LABEL[admin?.role] || admin?.role}</p>
            </div>
            <i className="fa-solid fa-chevron-down text-[9px] text-ink-faint hidden md:block" />
          </button>
          {menu === "profile" && (
            <div className="absolute right-0 mt-2 w-60 bg-white border border-line rounded-xl shadow-pop py-2 z-40 text-[13px]">
              <div className="px-4 pb-2 border-b border-line">
                <p className="font-medium text-ink truncate">{admin?.name}</p>
                <p className="text-ink-muted truncate text-[12px]">{admin?.email}</p>
              </div>
              <Link to="/account" onClick={() => setMenu(null)} className="flex items-center gap-2.5 px-4 py-2 hover:bg-gray-50 text-ink-soft"><i className="fa-solid fa-key w-4 text-ink-faint" /> Change password</Link>
              <button type="button" onClick={logoutAll} className="w-full flex items-center gap-2.5 px-4 py-2 hover:bg-gray-50 text-ink-soft"><i className="fa-solid fa-laptop w-4 text-ink-faint" /> Sign out everywhere</button>
              <button type="button" onClick={signOut} className="w-full flex items-center gap-2.5 px-4 py-2 hover:bg-gray-50 text-rose-600"><i className="fa-solid fa-right-from-bracket w-4" /> Sign out</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

export default function Layout() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const location = useLocation();
  const main = useRef(null);
  const todo = useApi("/admin/todo", null, { refetchInterval: 60000 });
  const toggle = () => {
    setCollapsed((value) => {
      try { localStorage.setItem(COLLAPSE_KEY, value ? "0" : "1"); } catch { /* ignore */ }
      return !value;
    });
  };
  useEffect(() => { main.current?.scrollTo(0, 0); }, [location.pathname]);
  return (
    <div className="flex h-screen overflow-hidden bg-canvas">
      <Sidebar collapsed={collapsed} onToggle={toggle} todo={todo.data} />
      <div className="flex-1 min-w-0 py-2 pr-2">
        <div className="h-full flex flex-col bg-white rounded-xl border border-line shadow-card overflow-hidden">
          <TopBar todo={todo.data} onRefresh={() => window.dispatchEvent(new Event("admin:refresh"))} />
          <main ref={main} className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
            <div className="max-w-[1400px] mx-auto"><Outlet /></div>
          </main>
        </div>
      </div>
    </div>
  );
}
