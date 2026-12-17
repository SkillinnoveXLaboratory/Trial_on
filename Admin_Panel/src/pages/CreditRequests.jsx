import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { dateTime, num } from "../lib/format";
import { Avatar, Badge, Card, EmptyState, ErrorState, Field, Modal, PageHeader, Pagination, Spinner, Table, Tabs, useToast } from "../components/ui";

function DecideModal({ request, mode, onClose }) {
  const toast = useToast();
  const [amount, setAmount] = useState(String(request?.amount || ""));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const approve = mode === "approve";
  const action = useAction(
    (body) => api(`/admin/credit-requests/${request._id}/${mode}`, { method: "POST", body }),
    {
      invalidate: ["/admin/credit-requests", "/admin/todo", "/admin/stats", "/admin/users", "/admin/transactions"],
      onSuccess: (out) => { toast(approve ? `Approved. New balance ${num(out.balance)}` : "Request rejected"); onClose(); },
      onError: (err) => setError(err.message),
    },
  );
  const n = parseInt(amount, 10);
  const ok = !approve || (Number.isInteger(n) && n > 0);
  return (
    <Modal
      open title={approve ? "Approve credit request" : "Reject credit request"} onClose={onClose}
      footer={<><button type="button" className="btn-light" onClick={onClose}>Cancel</button>
        <button type="button" className={approve ? "btn-success" : "btn-danger"} disabled={!ok || action.isPending} onClick={() => action.mutate(approve ? { amount: n, note } : { note })}>
          {action.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}{approve ? `Add ${ok ? num(n) : ""} credits` : "Reject"}
        </button></>}
    >
      <div className="flex items-center gap-3 bg-slate-50 rounded-lg p-3 mb-4">
        <Avatar name={request.org?.orgName || request.org?.name} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-gray-800 truncate">{request.org?.orgName || request.org?.name || "Deleted organisation"}</p>
          <p className="text-[11px] text-gray-400 truncate">{request.org?.email} · balance {num(request.org?.credits)}</p>
        </div>
        <div className="text-right"><p className="text-[11px] text-gray-400">Asked for</p><p className="text-lg font-bold text-gray-800">{num(request.amount)}</p></div>
      </div>
      {request.note && <p className="text-xs text-gray-600 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-4"><b>Their note:</b> {request.note}</p>}
      {approve && <Field label="Credits to add" hint="You can give more or fewer than they asked for."><input className="input" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>}
      <Field label={approve ? "Note to the shop (optional)" : "Reason (shown to the shop)"} className="mt-3">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={approve ? "e.g. Payment received, thank you" : "e.g. Payment not received yet"} />
      </Field>
      {error && <p className="text-xs text-rose-500 mt-3">{error}</p>}
    </Modal>
  );
}

export default function CreditRequests() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "pending";
  const page = Number(params.get("page") || 1);
  const [decide, setDecide] = useState(null);
  const query = useApi("/admin/credit-requests", { status, page, limit: 20 }, { keepPrevious: true });
  const todo = useApi("/admin/todo");
  const pending = todo.data?.items?.find((i) => i.key === "requests")?.count;
  const set = (patch) => setParams({ status, ...patch }, { replace: true });

  const columns = [
    {
      key: "org", label: "Organisation", render: (r) => (r.org ? (
        <Link to={`/users/${r.org._id}`} className="flex items-center gap-3 min-w-0 hover:text-blue-600">
          <Avatar name={r.org.orgName || r.org.name} />
          <div className="min-w-0"><p className="font-bold text-gray-800 truncate">{r.org.orgName || r.org.name}</p><p className="text-[11px] text-gray-400 truncate">{r.org.email}</p></div>
        </Link>
      ) : <span className="text-gray-400">Deleted organisation</span>),
    },
    { key: "amount", label: "Asked", render: (r) => <b className="text-gray-800">{num(r.amount)}</b> },
    { key: "balance", label: "Balance now", render: (r) => num(r.org?.credits) },
    { key: "note", label: "Note", render: (r) => <span className="text-gray-500 line-clamp-2 max-w-xs">{r.note || "—"}</span> },
    { key: "createdAt", label: "Requested", render: (r) => dateTime(r.createdAt) },
    {
      key: "status", label: "Status", render: (r) => (
        <div>
          <Badge status={r.status} />
          {r.status !== "pending" && <p className="text-[10px] text-gray-400 mt-1">{r.status === "approved" ? `+${num(r.approvedAmount)} · ` : ""}{r.decidedBy?.name || "admin"} · {dateTime(r.decidedAt)}</p>}
        </div>
      ),
    },
    {
      key: "actions", label: "", className: "text-right", render: (r) => (r.status === "pending" && r.org ? (
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-success" onClick={() => setDecide({ request: r, mode: "approve" })}><i className="fa-solid fa-check" /> Approve</button>
          <button type="button" className="btn-light" onClick={() => setDecide({ request: r, mode: "reject" })}><i className="fa-solid fa-xmark" /> Reject</button>
        </div>
      ) : null),
    },
  ];

  return (
    <>
      <PageHeader title="Credit requests" crumbs={[{ label: "Operations" }, { label: "Credit requests" }]} />
      <Card>
        <Tabs value={status} onChange={(v) => set({ status: v, page: "1" })} tabs={[["pending", "Pending", pending], ["approved", "Approved"], ["rejected", "Rejected"], ["", "All"]]} />
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table columns={columns} rows={query.data.requests} empty={<EmptyState icon="fa-solid fa-inbox" title={status === "pending" ? "No requests waiting" : "No requests"} text="Shops ask for credits from the Credits screen in the app." />} />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      </Card>
      {decide && <DecideModal request={decide.request} mode={decide.mode} onClose={() => setDecide(null)} />}
    </>
  );
}
