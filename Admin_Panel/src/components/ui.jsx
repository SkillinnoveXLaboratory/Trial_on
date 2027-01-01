import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { assetUrl } from "../lib/api";
import { initials } from "../lib/format";

/* ---------- page chrome ---------- */
// Big page title with its actions on the right (the section name and icon are in the top bar).
// A crumb with a link (e.g. back to Users from a user) shows as a small back link above the title.
export function PageHeader({ title, heading, subtitle, crumbs = [], actions }) {
  useEffect(() => {
    document.title = `${title} · TryonInteraktv Admin`;
  }, [title]);
  const back = [...crumbs].reverse().find((c) => c.to && c.to !== "/");
  return (
    <div className="mb-6">
      {back && (
        <Link to={back.to} className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-muted hover:text-ink mb-2">
          <i className="fa-solid fa-arrow-left text-[10px]" /> {back.label}
        </Link>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[26px] leading-tight font-semibold text-ink tracking-[-0.02em] truncate">{heading || title}</h1>
          {subtitle && <p className="text-[13px] text-ink-muted mt-1">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 flex-shrink-0">{actions}</div>}
      </div>
    </div>
  );
}

export function Card({ title, subtitle, actions, children, className = "", bodyClass = "" }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            {title && <h2 className="card-title">{title}</h2>}
            {subtitle && <p className="text-[12px] text-ink-muted mt-0.5">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

// Stat tile as in the reference: label, big number, and a soft icon panel on the right.
export function StatCard({ label, value, icon, change, hint, to }) {
  const body = (
    <>
      <div className="flex flex-col justify-between min-w-0 py-0.5">
        <span className="card-label truncate">{label}</span>
        <div>
          <h3 className="text-[28px] leading-none font-semibold text-ink tracking-[-0.02em] mt-3">{value}</h3>
          <div className="text-[12px] mt-2 min-h-[16px] text-ink-muted truncate">
            {typeof change === "number" && (
              <span className={`${change < 0 ? "text-[#e5484d]" : "text-emerald-600"} font-medium`}>
                <i className={`fa-solid ${change < 0 ? "fa-arrow-down" : "fa-arrow-up"} text-[9px]`} /> {Math.abs(change).toFixed(1)}%
              </span>
            )}
            {hint && <span className={typeof change === "number" ? "ml-1" : ""}>{hint}</span>}
          </div>
        </div>
      </div>
      <div className="icon-tile w-[72px] self-stretch flex-shrink-0 text-xl"><i className={icon} /></div>
    </>
  );
  const cls = "card p-4 flex items-stretch justify-between gap-3";
  return to ? <Link to={to} className={`${cls} hover:border-line-strong transition-colors`}>{body}</Link> : <div className={cls}>{body}</div>;
}

export function MiniStat({ label, value, icon }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-ink-muted flex items-center gap-1.5">{icon && <i className={`${icon} text-ink-faint text-[11px]`} />}{label}</p>
      <p className="text-[15px] font-semibold text-ink mt-1 truncate">{value}</p>
    </div>
  );
}

/* ---------- small pieces ---------- */
const STATUS_TONE = {
  active: "green", approved: "green", done: "green", ready: "green", running: "green", online: "green",
  pending: "amber", queued: "amber", starting: "amber", starting_gpu: "amber", processing: "dark", busy: "dark", loading: "amber", hidden: "gray",
  suspended: "rose", rejected: "rose", failed: "rose", offline: "rose", exited: "gray", stopped: "gray", off: "gray", destroyed: "gray", switched_off: "rose", unavailable: "gray",
};
const TONES = {
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/15", amber: "bg-amber-50 text-amber-700 ring-amber-600/15", rose: "bg-rose-50 text-rose-600 ring-rose-600/15",
  blue: "bg-gray-100 text-ink ring-ink/10", gray: "bg-gray-100 text-ink-muted ring-ink/5", indigo: "bg-gray-100 text-ink ring-ink/10", dark: "bg-ink text-white ring-ink",
};
const DOTS = { green: "bg-emerald-500", amber: "bg-amber-500", rose: "bg-rose-500", blue: "bg-ink", gray: "bg-ink-faint", indigo: "bg-ink", dark: "bg-white" };
export function Badge({ children, tone, status }) {
  const t = tone || STATUS_TONE[status] || "gray";
  return (
    <span className={`inline-flex items-center gap-1.5 h-[22px] px-2 rounded-md ring-1 ring-inset text-[11px] font-medium capitalize whitespace-nowrap ${TONES[t]}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${DOTS[t]}`} />
      {children ?? String(status || "").replace(/_/g, " ")}
    </span>
  );
}

export function Avatar({ name, size = "w-8 h-8", dark }) {
  return (
    <div className={`${size} rounded-full flex items-center justify-center text-[11px] font-semibold flex-shrink-0 ${dark ? "bg-ink text-white" : "bg-gray-100 text-ink ring-1 ring-inset ring-line"}`}>{initials(name)}</div>
  );
}

export function Thumb({ src, alt = "", className = "w-10 h-12" }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <div className={`${className} rounded-lg bg-tile border border-line flex items-center justify-center text-ink-faint`}><i className="fa-solid fa-shirt" /></div>;
  return <img src={assetUrl(src)} alt={alt} loading="lazy" onError={() => setBroken(true)} className={`${className} rounded-lg object-cover bg-tile flex-shrink-0`} />;
}

export function Spinner({ label = "Loading…" }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-muted">
      <i className="fa-solid fa-circle-notch fa-spin" /> {label}
    </div>
  );
}

export function EmptyState({ icon = "fa-regular fa-folder-open", title = "Nothing here yet", text, action }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-4">
      <div className="icon-tile w-12 h-12 text-lg mb-3"><i className={icon} /></div>
      <p className="text-[14px] font-semibold text-ink">{title}</p>
      {text && <p className="text-[12px] text-ink-muted mt-1 max-w-sm leading-relaxed">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <div className="card flex flex-col items-center text-center py-10">
      <div className="w-12 h-12 rounded-lg bg-rose-50 text-rose-500 flex items-center justify-center text-lg mb-3"><i className="fa-solid fa-triangle-exclamation" /></div>
      <p className="text-[14px] font-semibold text-ink">Could not load this page</p>
      <p className="text-[12px] text-ink-muted mt-1">{error?.message || "Something went wrong."}</p>
      {onRetry && <button type="button" onClick={onRetry} className="btn-light mt-4"><i className="fa-solid fa-rotate" /> Try again</button>}
    </div>
  );
}

export function Notice({ tone = "amber", icon = "fa-solid fa-circle-info", children }) {
  const t = {
    amber: "bg-amber-50/70 border-amber-200/70 text-amber-800", rose: "bg-rose-50/70 border-rose-200/70 text-rose-700",
    blue: "bg-gray-50 border-line text-ink-soft", green: "bg-emerald-50/70 border-emerald-200/70 text-emerald-800",
  }[tone];
  return <div className={`flex items-start gap-2.5 border rounded-lg px-3.5 py-2.5 text-[12px] leading-relaxed ${t}`}><i className={`${icon} mt-0.5`} /><div className="flex-1">{children}</div></div>;
}

/* ---------- tables ---------- */
// Rows are soft grey pills with a little space between them, as in the reference.
export function Table({ columns, rows, rowKey = (row) => row._id || row.id, onRowClick, empty }) {
  if (!rows?.length) return empty || <EmptyState />;
  return (
    <div className="overflow-x-auto -mx-1 px-1">
      <table className="min-w-full border-separate border-spacing-y-1.5 -my-1.5">
        <thead>
          <tr>{columns.map((c) => <th key={c.key} className={`th ${c.className || ""}`}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} onClick={onRowClick ? () => onRowClick(row) : undefined} className={`group ${onRowClick ? "cursor-pointer" : ""}`}>
              {columns.map((c) => <td key={c.key} className={`td group-hover:bg-gray-100 transition-colors ${c.className || ""}`}>{c.render ? c.render(row) : row[c.key]}</td>)}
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
    <div className="flex items-center justify-between pt-4 text-[12px] text-ink-muted">
      <span>Page {page} of {pages} · {total} total</span>
      <div className="flex gap-2">
        <button type="button" className="btn-light h-8" disabled={page <= 1} onClick={() => onPage(page - 1)}><i className="fa-solid fa-chevron-left text-[10px]" /> Prev</button>
        <button type="button" className="btn-light h-8" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next <i className="fa-solid fa-chevron-right text-[10px]" /></button>
      </div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="flex items-center gap-6 border-b border-line mb-4 overflow-x-auto">
      {tabs.map(([id, label, count]) => (
        <button key={id} type="button" onClick={() => onChange(id)} className={`tab ${value === id ? "tab-active" : ""}`}>
          {label}{typeof count === "number" && count > 0 && <span className="ml-1.5 px-1.5 py-px rounded-md bg-gray-100 text-ink text-[11px]">{count}</span>}
        </button>
      ))}
    </div>
  );
}

// Segmented control (grey track, white selected pill).
export function Segmented({ options, value, onChange, disabled, label }) {
  return (
    <div className="inline-flex rounded-lg bg-gray-100 p-1 gap-0.5" role="radiogroup" aria-label={label}>
      {options.map(([id, name]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} disabled={disabled} onClick={() => value !== id && onChange(id)}
          className={`h-7 px-3.5 rounded-md text-[12px] font-medium transition ${value === id ? "bg-white text-ink shadow-card ring-1 ring-ink/5" : "text-ink-muted hover:text-ink"}`}>{name}</button>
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
      {error ? <span className="block text-[11px] text-rose-600 mt-1">{error}</span> : hint ? <span className="block text-[11px] text-ink-faint mt-1 leading-relaxed">{hint}</span> : null}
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
      <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-ink-faint"><i className="fa-solid fa-magnifying-glass text-[11px]" /></span>
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} className="input pl-8" aria-label={placeholder} />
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
      className={`relative inline-flex flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${big ? "h-6 w-11" : "h-5 w-9"} ${checked ? "bg-ink" : "bg-gray-200"}`}
    >
      <span className={`inline-block transform rounded-full bg-white shadow-sm transition-transform ${big ? "h-[18px] w-[18px]" : "h-3.5 w-3.5"} ${checked ? (big ? "translate-x-[23px]" : "translate-x-[19px]") : "translate-x-[3px]"}`} />
    </button>
  );
}

export function DetailList({ items }) {
  return (
    <dl className="divide-y divide-line">
      {items.filter(Boolean).map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-2.5 text-[13px]">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="text-ink font-medium text-right min-w-0 break-words">{value ?? "—"}</dd>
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
      <div className="fixed inset-0 bg-ink/30 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} className={`relative w-full ${size} bg-white rounded-xl shadow-pop border border-line my-8`}>
        <div className="flex items-center justify-between px-5 pt-4 pb-3">
          <h2 className="card-title">{title}</h2>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-lg text-ink-faint hover:text-ink hover:bg-gray-100 flex items-center justify-center" aria-label="Close"><i className="fa-solid fa-xmark" /></button>
        </div>
        <div className="px-5 pb-4 max-h-[70vh] overflow-y-auto">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 px-5 py-3 border-t border-line bg-gray-50/70 rounded-b-xl">{footer}</div>}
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
      <div className="text-[13px] text-ink-soft leading-relaxed">{message}</div>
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
          <div key={t.id} className="flex items-start gap-2.5 px-4 py-3 rounded-xl shadow-pop text-[13px] font-medium bg-ink text-white border border-white/10">
            <i className={`fa-solid ${t.tone === "error" ? "fa-circle-exclamation text-[#ff6b70]" : t.tone === "info" ? "fa-circle-info text-white/70" : "fa-circle-check text-emerald-400"} mt-0.5`} />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
