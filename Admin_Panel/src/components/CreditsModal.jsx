import { useState } from "react";
import { api } from "../lib/api";
import { useAction } from "../lib/hooks";
import { num } from "../lib/format";
import { Field, Modal, Toggle, useToast } from "./ui";

const MODES = [
  ["add", "Add", "fa-plus", "bg-emerald-50 border-emerald-200 text-emerald-700"],
  ["deduct", "Deduct", "fa-minus", "bg-rose-50 border-rose-200 text-rose-600"],
  ["set", "Set exact", "fa-pen", "bg-blue-50 border-blue-200 text-blue-700"],
];

// Balance shown in tables and cards: a number, or "Unlimited" for accounts that are never charged.
export function Balance({ user, className = "font-bold text-gray-800" }) {
  if (user.unlimitedCredits) return <span className={`${className} text-emerald-600`} title="Unlimited: try-ons are never charged"><i className="fa-solid fa-infinity" /> Unlimited</span>;
  return <span className={className}>{num(user.credits)}</span>;
}

// Add, deduct or set an organisation's credits, or switch it to unlimited.
export default function CreditsModal({ open, onClose, user }) {
  const toast = useToast();
  const [mode, setMode] = useState("add");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const close = () => { setAmount(""); setNote(""); setError(""); setMode("add"); onClose(); };
  const invalidate = [`/admin/users/${user._id}`, "/admin/users", "/admin/stats", "/admin/transactions"];

  const raw = parseInt(amount, 10);
  const n = Number.isNaN(raw) ? null : Math.abs(raw);
  const after = n === null ? null : mode === "add" ? user.credits + n : mode === "deduct" ? user.credits - n : n;
  const valid = n !== null && (mode === "set" ? n !== user.credits : n > 0) && after >= 0;

  const action = useAction((body) => api(`/admin/users/${user._id}/credits`, { method: "POST", body }), {
    invalidate,
    onSuccess: (out) => { toast(`Balance is now ${num(out.balance)} credits`); close(); },
    onError: (err) => setError(err.message),
  });
  const unlimited = useAction((on) => api(`/admin/users/${user._id}`, { method: "PUT", body: { unlimitedCredits: on } }), {
    invalidate,
    onSuccess: (out) => toast(out.user.unlimitedCredits ? "Unlimited credits on: try-ons are free for this shop" : "Unlimited credits off: try-ons use the balance again"),
    onError: (err) => setError(err.message),
  });
  const submit = () => action.mutate(mode === "set" ? { set: n, note } : { amount: mode === "add" ? n : -n, note });
  const label = mode === "add" ? `Add ${n || ""} credits` : mode === "deduct" ? `Deduct ${n || ""} credits` : `Set balance to ${n ?? ""}`;

  return (
    <Modal
      open={open} title="Edit credits" onClose={close}
      footer={<><button type="button" className="btn-light" onClick={close}>Close</button>
        <button type="button" className={mode === "deduct" ? "btn-danger" : "btn-success"} disabled={!valid || action.isPending} onClick={submit}>
          {action.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}{label}
        </button></>}
    >
      <div className="flex items-center justify-between gap-4 rounded-lg border border-gray-100 px-4 py-3 mb-4">
        <div>
          <p className="text-sm font-bold text-gray-800">Unlimited credits</p>
          <p className="text-[11px] text-gray-500">Try-ons are never charged and never refused. The balance below is kept for when you switch it off.</p>
        </div>
        <Toggle size="lg" label="Unlimited credits" checked={!!user.unlimitedCredits} disabled={unlimited.isPending} onChange={(on) => { setError(""); unlimited.mutate(on); }} />
      </div>

      <div className="flex items-center justify-between bg-slate-50 rounded-lg px-4 py-3 mb-4">
        <span className="text-xs text-gray-500">Current balance</span>
        <span className="text-lg font-bold text-gray-800">{num(user.credits)}{after !== null && valid && <span className="text-sm text-gray-400 font-semibold"> → {num(after)}</span>}</span>
      </div>
      <div className="grid grid-cols-3 gap-2 mb-4">
        {MODES.map(([id, name, icon, on]) => (
          <button key={id} type="button" onClick={() => { setMode(id); setError(""); }} className={`btn py-2.5 border ${mode === id ? on : "bg-white border-gray-200 text-gray-500"}`}>
            <i className={`fa-solid ${icon}`} /> {name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 mb-3">
        {(mode === "set" ? [0, 50, 100, 500, 1000] : [25, 50, 100, 250, 500]).map((v) => <button key={v} type="button" className="btn-light" onClick={() => setAmount(String(v))}>{v}</button>)}
      </div>
      <Field label={mode === "set" ? "New balance" : "Credits"}><input className="input" type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Note (shown in the shop's history)" className="mt-3"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Paid ₹2,000 by UPI" /></Field>
      {mode === "deduct" && n > user.credits && <p className="text-xs text-rose-500 mt-2">The balance cannot go below zero.</p>}
      {mode === "set" && n === user.credits && <p className="text-xs text-gray-400 mt-2">That is already the balance.</p>}
      {error && <p className="text-xs text-rose-500 mt-2">{error}</p>}
    </Modal>
  );
}
