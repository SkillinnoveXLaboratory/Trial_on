import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { assetUrl } from "../lib/api";
import { initials } from "../lib/format";

/* ---------- page chrome ---------- */
export function PageHeader({ title, crumbs = [], actions }) {
  useEffect(() => {
    document.title = `${title} · Drape Admin`;
  }, [title]);
  return (
    <div className="mb-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <h1 className="text-xl font-bold text-gray-800 tracking-tight">{title}</h1>
        <nav aria-label="Breadcrumb" className="text-xs text-gray-500 flex items-center space-x-2 flex-wrap">
          <Link to="/" className="hover:text-blue-600">Drape</Link>
          {crumbs.map((crumb, index) => (
            <span key={`${crumb.label}-${index}`} className="flex items-center space-x-2">
              <i className="fa-solid fa-chevron-right text-[9px] text-gray-400" />
              {crumb.to ? <Link to={crumb.to} className="hover:text-blue-600">{crumb.label}</Link> : <span className="text-gray-400">{crumb.label}</span>}
            </span>
          ))}
        </nav>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 mt-3">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = "", bodyClass = "" }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          {title && <h2 className="card-title">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function StatCard({ label, value, icon, change, hint, tone = "blue", to }) {
  const tones = { blue: "bg-blue-50 text-blue-500", green: "bg-emerald-50 text-emerald-500", amber: "bg-amber-50 text-amber-500", rose: "bg-rose-50 text-rose-500", indigo: "bg-indigo-50 text-indigo-500", teal: "bg-teal-50 text-teal-500" };
  const body = (
    <>
      <div className="flex items-center justify-between">
        <span className="card-label">{label}</span>
        <div className={`w-10 h-10 rounded-full flex items-center justify-center text-base ${tones[tone]}`}><i className={icon} /></div>
      </div>
      <div className="my-3"><h3 className="text-2xl font-bold text-gray-800">{value}</h3></div>
      <div className="text-xs font-medium min-h-[16px]">
        {typeof change === "number" && (
          <span className={`${change < 0 ? "text-red-500" : "text-emerald-500"} font-semibold`}>
            <i className={`fa-solid ${change < 0 ? "fa-arrow-down" : "fa-arrow-up"} text-[10px]`} /> {Math.abs(change).toFixed(2)}%
          </span>
        )}
        {hint && <span className={`text-gray-400 ${typeof change === "number" ? "ml-1" : ""}`}>{hint}</span>}
      </div>
    </>
  );
  const cls = "card flex flex-col justify-between";
  return to ? <Link to={to} className={`${cls} hover:border-blue-200 transition-colors`}>{body}</Link> : <div className={cls}>{body}</div>;
}

export function MiniStat({ label, value, icon, tone = "text-gray-400" }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-gray-400 font-semibold uppercase tracking-wider flex items-center gap-1.5"><i className={`${icon} ${tone}`} />{label}</p>
      <p className="text-base font-bold text-gray-800 mt-1 truncate">{value}</p>
    </div>
  );
}

/* ---------- small pieces ---------- */
const STATUS_TONE = {
  active: "green", approved: "green", done: "green", ready: "green", running: "green", online: "green",
  pending: "amber", queued: "amber", starting: "amber", starting_gpu: "amber", processing: "blue", busy: "blue", loading: "amber", hidden: "gray",
  suspended: "rose", rejected: "rose", failed: "rose", offline: "rose", exited: "gray", stopped: "gray", off: "gray", destroyed: "gray", switched_off: "rose", unavailable: "gray",
};
const TONES = {
  green: "bg-emerald-50 text-emerald-600", amber: "bg-amber-50 text-amber-600", rose: "bg-rose-50 text-rose-500", blue: "bg-blue-50 text-blue-600",
  gray: "bg-gray-100 text-gray-500", indigo: "bg-indigo-50 text-indigo-600", dark: "bg-[#1e1f29] text-[#c8f169]",
};
export function Badge({ children, tone, status }) {
  const t = tone || STATUS_TONE[status] || "gray";
  return <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide whitespace-nowrap ${TONES[t]}`}>{children ?? String(status || "").replace(/_/g, " ")}</span>;
}

export function Avatar({ name, size = "w-9 h-9", dark }) {
  return (
    <div className={`${size} rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${dark ? "bg-[#1e1f29] text-[#c8f169]" : "bg-blue-50 text-blue-600"}`}>{initials(name)}</div>
  );
}

export function Thumb({ src, alt = "", className = "w-10 h-12" }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <div className={`${className} rounded-lg bg-gray-100 flex items-center justify-center text-gray-300`}><i className="fa-solid fa-shirt" /></div>;
  return <img src={assetUrl(src)} alt={alt} loading="lazy" onError={() => setBroken(true)} className={`${className} rounded-lg object-cover bg-gray-100 flex-shrink-0`} />;
}

export function Spinner({ label = "Loading…" }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-gray-400">
      <i className="fa-solid fa-circle-notch fa-spin" /> {label}
    </div>
  );
}

export function EmptyState({ icon = "fa-regular fa-folder-open", title = "Nothing here yet", text, action }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-4">
      <div className="w-12 h-12 rounded-full bg-slate-50 flex items-center justify-center text-gray-300 text-xl mb-3"><i className={icon} /></div>
      <p className="text-sm font-bold text-gray-700">{title}</p>
      {text && <p className="text-xs text-gray-400 mt-1 max-w-sm">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <div className="card flex flex-col items-center text-center py-10">
      <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-500 flex items-center justify-center text-xl mb-3"><i className="fa-solid fa-triangle-exclamation" /></div>
      <p className="text-sm font-bold text-gray-700">Could not load this page</p>
      <p className="text-xs text-gray-400 mt-1">{error?.message || "Something went wrong."}</p>
      {onRetry && <button type="button" onClick={onRetry} className="btn-light mt-4"><i className="fa-solid fa-rotate" /> Try again</button>}
    </div>
  );
}

export function Notice({ tone = "amber", icon = "fa-solid fa-circle-info", children }) {
  const t = { amber: "bg-amber-50 border-amber-100 text-amber-700", rose: "bg-rose-50 border-rose-100 text-rose-600", blue: "bg-blue-50 border-blue-100 text-blue-700", green: "bg-emerald-50 border-emerald-100 text-emerald-700" }[tone];
  return <div className={`flex items-start gap-2.5 border rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${t}`}><i className={`${icon} mt-0.5`} /><div className="flex-1">{children}</div></div>;
}

/* ---------- tables ---------- */
export function Table({ columns, rows, rowKey = (row) => row._id || row.id, onRowClick, empty }) {
  if (!rows?.length) return empty || <EmptyState />;
  return (
    <div className="overflow-x-auto -mx-5">
      <table className="min-w-full">
        <thead className="bg-slate-50/70 border-y border-gray-100">
          <tr>{columns.map((c) => <th key={c.key} className={`th ${c.className || ""}`}>{c.label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-50">
          {rows.map((row) => (
            <tr key={rowKey(row)} onClick={onRowClick ? () => onRowClick(row) : undefined} className={onRowClick ? "cursor-pointer hover:bg-slate-50/60" : "hover:bg-slate-50/40"}>
              {columns.map((c) => <td key={c.key} className={`td ${c.className || ""}`}>{c.render ? c.render(row) : row[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, limit, total, onPage }) {
  const pages = Math.max(1, Math.ceil((total || 0) / (limit || 20)));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between pt-4 text-xs text-gray-500">
      <span>Page {page} of {pages} · {total} total</span>
      <div className="flex gap-2">
        <button type="button" className="btn-light" disabled={page <= 1} onClick={() => onPage(page - 1)}><i className="fa-solid fa-chevron-left" /> Prev</button>
        <button type="button" className="btn-light" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next <i className="fa-solid fa-chevron-right" /></button>
      </div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="flex items-center gap-5 border-b border-gray-100 mb-4 overflow-x-auto">
      {tabs.map(([id, label, count]) => (
        <button key={id} type="button" onClick={() => onChange(id)} className={`tab ${value === id ? "tab-active" : ""}`}>
          {label}{typeof count === "number" && count > 0 && <span className="ml-1.5 px-1.5 rounded-full bg-blue-50 text-blue-600 text-[10px]">{count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------- forms ---------- */
export function Field({ label, hint, error, children, className = "" }) {
  return (
    <label className={`block ${className}`}>
      {label && <span className="label">{label}</span>}
      {children}
      {error ? <span className="block text-[11px] text-rose-500 mt-1">{error}</span> : hint ? <span className="block text-[11px] text-gray-400 mt-1">{hint}</span> : null}
    </label>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className = "w-full sm:w-64" }) {
  const [text, setText] = useState(value || "");
  useEffect(() => setText(value || ""), [value]);
  useEffect(() => {
    if (text === (value || "")) return undefined;
    const t = setTimeout(() => onChange(text), 350);
    return () => clearTimeout(t);
  }, [text, value, onChange]);
  return (
    <div className={`relative ${className}`}>
      <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400"><i className="fa-solid fa-magnifying-glass text-xs" /></span>
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} className="input pl-9" aria-label={placeholder} />
    </div>
  );
}

export function Select({ value, onChange, options, className = "" }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`input w-auto pr-8 ${className}`}>
      {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label, disabled, size = "md" }) {
  const big = size === "lg";
  return (
    <button
      type="button" role="switch" aria-checked={!!checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${big ? "h-7 w-12" : "h-5 w-9"} ${checked ? "bg-emerald-500" : "bg-gray-300"}`}
    >
      <span className={`inline-block transform rounded-full bg-white shadow transition-transform ${big ? "h-5 w-5" : "h-3.5 w-3.5"} ${checked ? (big ? "translate-x-6" : "translate-x-[18px]") : "translate-x-1"}`} />
    </button>
  );
}

export function DetailList({ items }) {
  return (
    <dl className="divide-y divide-gray-50">
      {items.filter(Boolean).map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-2.5 text-xs">
          <dt className="text-gray-400 font-medium">{label}</dt>
          <dd className="text-gray-700 font-semibold text-right min-w-0 break-words">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- dialogs ---------- */
export function Modal({ open, title, onClose, children, footer, size = "max-w-lg" }) {
  const panel = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const onKey = (e) => { if (e.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", onKey);
    panel.current?.querySelector("input:not([type=hidden]):not([type=checkbox]), textarea, select")?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 overflow-y-auto">
      <div className="fixed inset-0 bg-[#1e1f29]/50" onClick={onClose} aria-hidden="true" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} className={`relative w-full ${size} bg-white rounded-xl shadow-xl border border-gray-100 my-8`}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h2 className="card-title">{title}</h2>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1" aria-label="Close"><i className="fa-solid fa-xmark" /></button>
        </div>
        <div className="px-5 py-4 max-h-[70vh] overflow-y-auto">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 px-5 py-3 border-t border-gray-100 bg-slate-50/60 rounded-b-xl">{footer}</div>}
      </div>
    </div>
  );
}

// Confirmation with optional typed check (e.g. type the instance id to destroy).
export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", tone = "primary", typeToConfirm, busy, onConfirm, onClose }) {
  const [typed, setTyped] = useState("");
  useEffect(() => { if (open) setTyped(""); }, [open]);
  const ok = !typeToConfirm || typed.trim() === String(typeToConfirm);
  return (
    <Modal
      open={open} title={title} onClose={onClose}
      footer={<>
        <button type="button" className="btn-light" onClick={onClose}>Cancel</button>
        <button type="button" className={tone === "danger" ? "btn-danger" : "btn-primary"} disabled={!ok || busy} onClick={onConfirm}>
          {busy && <i className="fa-solid fa-circle-notch fa-spin" />}{confirmLabel}
        </button>
      </>}
    >
      <div className="text-sm text-gray-600 leading-relaxed">{message}</div>
      {typeToConfirm && (
        <Field label={`Type ${typeToConfirm} to confirm`} className="mt-4">
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </Field>
      )}
    </Modal>
  );
}

/* ---------- toasts ---------- */
const ToastContext = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((message, tone = "success") => {
    const id = Math.random().toString(36).slice(2);
    setItems((list) => [...list, { id, message: String(message), tone }]);
    setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), tone === "error" ? 6000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`flex items-start gap-2.5 px-4 py-3 rounded-lg shadow-lg text-xs font-semibold text-white ${t.tone === "error" ? "bg-rose-500" : t.tone === "info" ? "bg-[#1e1f29]" : "bg-emerald-500"}`}>
            <i className={`fa-solid ${t.tone === "error" ? "fa-circle-exclamation" : t.tone === "info" ? "fa-circle-info" : "fa-circle-check"} mt-0.5`} />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
