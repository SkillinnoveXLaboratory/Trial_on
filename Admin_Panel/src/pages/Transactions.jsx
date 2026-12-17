import { Link, useSearchParams } from "react-router-dom";
import { useApi } from "../lib/hooks";
import { dateTime, num, TX_LABEL } from "../lib/format";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Select, Spinner, Table } from "../components/ui";

const KIND_TONE = { topup: "green", welcome: "green", refund: "blue", adjust: "amber", tryon_photo: "gray", tryon_video: "indigo" };

export default function Transactions() {
  const [params, setParams] = useSearchParams();
  const kind = params.get("kind") || "";
  const org = params.get("org") || "";
  const page = Number(params.get("page") || 1);
  const query = useApi("/admin/transactions", { kind, org, page, limit: 30 }, { keepPrevious: true });
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader title="Credit ledger" crumbs={[{ label: "Catalogue" }, { label: "Credit ledger" }]} />
      <Card>
        <div className="flex flex-wrap gap-3 mb-4 items-center">
          <Select value={kind} onChange={(v) => set({ kind: v, page: "" })} options={[["", "All types"], ...Object.entries(TX_LABEL)]} />
          {org && <button type="button" className="btn-light" onClick={() => set({ org: "", page: "" })}><i className="fa-solid fa-xmark" /> One organisation only</button>}
          <p className="text-xs text-gray-400 ml-auto">Every credit change is recorded here and can’t be edited.</p>
        </div>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table
              rows={query.data.transactions}
              empty={<EmptyState icon="fa-solid fa-wallet" title="No transactions" />}
              columns={[
                { key: "createdAt", label: "When", render: (t) => dateTime(t.createdAt) },
                { key: "org", label: "Organisation", render: (t) => (t.org ? <Link to={`/users/${t.org._id}`} className="font-semibold text-gray-800 hover:text-blue-600">{t.org.orgName || t.org.name}</Link> : <span className="text-gray-400">Deleted</span>) },
                { key: "kind", label: "Type", render: (t) => <Badge tone={KIND_TONE[t.kind]}>{TX_LABEL[t.kind] || t.kind}</Badge> },
                { key: "note", label: "Note", render: (t) => <span className="text-gray-500">{t.note || "—"}{t.by?.name ? ` · by ${t.by.name}` : ""}</span> },
                { key: "delta", label: "Change", className: "text-right", render: (t) => <b className={t.delta > 0 ? "text-emerald-600" : "text-gray-800"}>{t.delta > 0 ? `+${num(t.delta)}` : num(t.delta)}</b> },
                { key: "balanceAfter", label: "Balance after", className: "text-right", render: (t) => num(t.balanceAfter) },
              ]}
            />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      </Card>
    </>
  );
}
