import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useAction, useApi } from "../lib/hooks";
import { ago, dateTime, money, num, ROLE_LABEL, TX_LABEL } from "../lib/format";
import { Avatar, Badge, Card, ConfirmDialog, DetailList, EmptyState, ErrorState, Field, Modal, PageHeader, Spinner, Table, Tabs, Thumb, useToast } from "../components/ui";
import { UserFormModal } from "./Users";

function CreditsModal({ open, onClose, user }) {
  const toast = useToast();
  const [mode, setMode] = useState("add");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const close = () => { setAmount(""); setNote(""); setError(""); setMode("add"); onClose(); };
  const n = Math.abs(parseInt(amount, 10) || 0);
  const action = useAction((body) => api(`/admin/users/${user._id}/credits`, { method: "POST", body }), {
    invalidate: [`/admin/users/${user._id}`, "/admin/users", "/admin/stats", "/admin/transactions"],
    onSuccess: (out) => { toast(`Balance is now ${num(out.balance)} credits`); close(); },
    onError: (err) => setError(err.message),
  });
  return (
    <Modal
      open={open} title="Update credits" onClose={close}
      footer={<><button type="button" className="btn-light" onClick={close}>Cancel</button>
        <button type="button" className={mode === "add" ? "btn-success" : "btn-danger"} disabled={!n || action.isPending} onClick={() => action.mutate({ amount: mode === "add" ? n : -n, note })}>
          {action.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}{mode === "add" ? `Add ${n || ""} credits` : `Deduct ${n || ""} credits`}
        </button></>}
    >
      <div className="flex items-center justify-between bg-slate-50 rounded-lg px-4 py-3 mb-4">
        <span className="text-xs text-gray-500">Current balance</span>
        <span className="text-lg font-bold text-gray-800">{num(user.credits)}</span>
      </div>
      <div className="grid grid-cols-2 gap-2 mb-4">
        {[["add", "Add credits", "fa-plus"], ["deduct", "Deduct credits", "fa-minus"]].map(([id, label, icon]) => (
          <button key={id} type="button" onClick={() => setMode(id)} className={`btn py-2.5 border ${mode === id ? (id === "add" ? "bg-emerald-50 border-emerald-200 text-emerald-700" : "bg-rose-50 border-rose-200 text-rose-600") : "bg-white border-gray-200 text-gray-500"}`}>
            <i className={`fa-solid ${icon}`} /> {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 mb-3">
        {[25, 50, 100, 250, 500].map((v) => <button key={v} type="button" className="btn-light" onClick={() => setAmount(String(v))}>{v}</button>)}
      </div>
      <Field label="Credits"><input className="input" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Note (shown in the shop's history)" className="mt-3"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Paid ₹2,000 by UPI" /></Field>
      {mode === "deduct" && n > user.credits && <p className="text-xs text-rose-500 mt-2">The balance cannot go below zero.</p>}
      {error && <p className="text-xs text-rose-500 mt-2">{error}</p>}
    </Modal>
  );
}

export default function UserDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { admin, isSuper } = useAuth();
  const [tab, setTab] = useState("garments");
  const [modal, setModal] = useState(null);
  const query = useApi(`/admin/users/${id}`);
  const update = useAction((body) => api(`/admin/users/${id}`, { method: "PUT", body }), {
    invalidate: [`/admin/users/${id}`, "/admin/users", "/admin/stats"],
    onSuccess: () => { toast("Saved"); setModal(null); },
    onError: (err) => toast(err.message, "error"),
  });
  const remove = useAction(() => api(`/admin/users/${id}`, { method: "DELETE" }), {
    invalidate: ["/admin/users", "/admin/stats"],
    onSuccess: () => { toast("User deleted"); navigate("/users"); },
    onError: (err) => toast(err.message, "error"),
  });

  if (query.isPending) return <><PageHeader title="User" crumbs={[{ label: "Users", to: "/users" }, { label: "Details" }]} /><Spinner /></>;
  if (query.isError) return <><PageHeader title="User" crumbs={[{ label: "Users", to: "/users" }, { label: "Details" }]} /><ErrorState error={query.error} onRetry={() => query.refetch()} /></>;

  const { user: u, products, transactions, requests, jobs } = query.data;
  const isOrg = u.role === "org";
  const self = admin?._id === u._id;
  const canManage = isOrg || isSuper;
  const suspended = u.status === "suspended";

  return (
    <>
      <PageHeader
        title={isOrg ? u.orgName || u.name : u.name}
        crumbs={[{ label: "Users", to: "/users" }, { label: "Details" }]}
        actions={canManage && (
          <>
            <button type="button" className="btn-light" onClick={() => setModal("edit")}><i className="fa-solid fa-pen" /> Edit</button>
            {isOrg && <button type="button" className="btn-success" onClick={() => setModal("credits")}><i className="fa-solid fa-coins" /> Credits</button>}
            {!self && <button type="button" className="btn-light" onClick={() => setModal("suspend")}><i className={`fa-solid ${suspended ? "fa-circle-check" : "fa-ban"}`} /> {suspended ? "Reactivate" : "Suspend"}</button>}
            {!self && <button type="button" className="btn-danger" onClick={() => setModal("delete")}><i className="fa-solid fa-trash" /> Delete</button>}
          </>
        )}
      />
      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-12 lg:col-span-4 space-y-6">
          <Card>
            <div className="flex items-center gap-3 mb-4">
              <Avatar name={u.orgName || u.name} size="w-12 h-12" dark={!isOrg} />
              <div className="min-w-0">
                <p className="font-bold text-gray-800 truncate">{u.name}</p>
                <p className="text-xs text-gray-400 truncate">{u.email}</p>
              </div>
            </div>
            {isOrg && (
              <div className="rounded-xl bg-[#1e1f29] text-white p-4 mb-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#98a6ad] font-bold">Credit balance</p>
                  <p className="text-3xl font-bold mt-1">{num(u.credits)}</p>
                </div>
                <div className="w-11 h-11 rounded-full bg-[#c8f169] text-[#0b0b0f] flex items-center justify-center"><i className="fa-solid fa-coins" /></div>
              </div>
            )}
            <DetailList items={[
              ["Role", <Badge key="r" tone={isOrg ? "blue" : "indigo"}>{ROLE_LABEL[u.role]}</Badge>],
              ["Status", <Badge key="s" status={u.status} />],
              isOrg && ["Organisation", u.orgName],
              ["Phone", u.phone || "—"],
              isOrg && ["Garments", num(products.length)],
              ["Joined", dateTime(u.createdAt)],
              ["Last sign in", ago(u.lastLoginAt)],
            ]} />
          </Card>
        </div>

        <div className="col-span-12 lg:col-span-8">
          <Card>
            <Tabs value={tab} onChange={setTab} tabs={[
              ["garments", "Garments", products.length],
              ["ledger", "Credit history", transactions.length],
              ["requests", "Credit requests", requests.filter((r) => r.status === "pending").length],
              ["jobs", "Try-ons", jobs.length],
            ]} />
            {tab === "garments" && (products.length ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-4">
                {products.map((p) => (
                  <div key={p._id} className="border border-gray-100 rounded-xl overflow-hidden">
                    <Thumb src={p.image} alt={p.name} className="w-full aspect-[4/5]" />
                    <div className="p-2.5">
                      <p className="text-xs font-bold text-gray-800 truncate">{p.name}</p>
                      <p className="text-[11px] text-gray-400 flex items-center justify-between">{p.category}{p.price ? ` · ${money(p.price)}` : ""}<Badge status={p.status} /></p>
                    </div>
                  </div>
                ))}
              </div>
            ) : <EmptyState icon="fa-solid fa-shirt" title="No garments" text={isOrg ? "This shop has not added garments yet." : "Admins do not own garments."} />)}
            {tab === "ledger" && (
              <Table
                rows={transactions}
                empty={<EmptyState icon="fa-solid fa-wallet" title="No credit history" />}
                columns={[
                  { key: "createdAt", label: "When", render: (t) => dateTime(t.createdAt) },
                  { key: "kind", label: "Type", render: (t) => TX_LABEL[t.kind] || t.kind },
                  { key: "note", label: "Note", render: (t) => <span className="text-gray-500">{t.note || "—"}{t.by?.name ? ` · by ${t.by.name}` : ""}</span> },
                  { key: "delta", label: "Change", className: "text-right", render: (t) => <b className={t.delta > 0 ? "text-emerald-600" : "text-gray-800"}>{t.delta > 0 ? `+${t.delta}` : t.delta}</b> },
                  { key: "balanceAfter", label: "Balance", className: "text-right", render: (t) => num(t.balanceAfter) },
                ]}
              />
            )}
            {tab === "requests" && (
              <Table
                rows={requests}
                empty={<EmptyState icon="fa-solid fa-hand-holding-dollar" title="No credit requests" />}
                columns={[
                  { key: "createdAt", label: "When", render: (r) => dateTime(r.createdAt) },
                  { key: "amount", label: "Asked", render: (r) => <b>{num(r.amount)}</b> },
                  { key: "approvedAmount", label: "Given", render: (r) => (r.status === "approved" ? num(r.approvedAmount) : "—") },
                  { key: "note", label: "Note", render: (r) => <span className="text-gray-500">{r.note || "—"}</span> },
                  { key: "status", label: "Status", render: (r) => <Badge status={r.status} /> },
                ]}
              />
            )}
            {tab === "jobs" && (
              <Table
                rows={jobs}
                empty={<EmptyState icon="fa-solid fa-wand-magic-sparkles" title="No try-ons yet" />}
                columns={[
                  { key: "createdAt", label: "When", render: (j) => dateTime(j.createdAt) },
                  { key: "kind", label: "Kind", render: (j) => <Badge tone={j.kind === "video" ? "amber" : "blue"}>{j.kind === "video" ? "Live" : "Photo"}</Badge> },
                  { key: "productName", label: "Garment" },
                  { key: "cost", label: "Credits", render: (j) => `${j.cost}${j.refunded ? " (refunded)" : ""}` },
                  { key: "status", label: "Status", render: (j) => <Badge status={j.status} /> },
                ]}
              />
            )}
          </Card>
        </div>
      </div>

      <UserFormModal open={modal === "edit"} onClose={() => setModal(null)} user={u} />
      {isOrg && <CreditsModal open={modal === "credits"} onClose={() => setModal(null)} user={u} />}
      <ConfirmDialog
        open={modal === "suspend"} title={suspended ? "Reactivate account?" : "Suspend account?"}
        message={suspended ? "They can sign in and use try-on again." : "They are signed out on every device right away and cannot sign in until you reactivate them. Their data is kept."}
        confirmLabel={suspended ? "Reactivate" : "Suspend"} tone={suspended ? "primary" : "danger"} busy={update.isPending}
        onConfirm={() => update.mutate({ status: suspended ? "active" : "suspended" })} onClose={() => setModal(null)}
      />
      <ConfirmDialog
        open={modal === "delete"} title="Delete this user?" tone="danger" busy={remove.isPending} typeToConfirm={u.email}
        message={<>This permanently deletes <b>{u.email}</b>{isOrg ? <>, their {products.length} garments and credit requests. Their balance of <b>{num(u.credits)}</b> credits is lost.</> : "."} The credit ledger is kept for your records.</>}
        confirmLabel="Delete forever" onConfirm={() => remove.mutate()} onClose={() => setModal(null)}
      />
    </>
  );
}
