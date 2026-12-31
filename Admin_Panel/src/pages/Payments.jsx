import { Link, useSearchParams } from "react-router-dom";
import { useApi } from "../lib/hooks";
import { dateTime, num } from "../lib/format";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Select, Spinner, StatCard, Table } from "../components/ui";

const TONE = { paid: "green", created: "amber", failed: "rose", expired: "gray" };
const LABEL = { paid: "Paid", created: "Not paid yet", failed: "Failed", expired: "Expired" };
const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

export default function Payments() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") || "";
  const page = Number(params.get("page") || 1);
  const query = useApi("/admin/payments", { status, page, limit: 30 }, { keepPrevious: true });
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };
  const month = query.data?.month;
  return (
    <>
      <PageHeader title="Payments" subtitle="Credits shops bought in the app with Cashfree." crumbs={[{ label: "Catalogue" }, { label: "Payments" }]}
        actions={<Link to="/settings" className="btn-light"><i className="fa-solid fa-gear" /> Cashfree settings</Link>} />
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 mb-4">
        <StatCard label="Received this month" value={month ? rupees(month.amount) : "…"} icon="fa-solid fa-indian-rupee-sign" hint={month ? `${num(month.count)} payment${month.count === 1 ? "" : "s"}` : ""} />
        <StatCard label="Credits sold this month" value={month ? num(month.amount) : "…"} icon="fa-solid fa-coins" hint="1 credit = ₹1" />
        <StatCard label="All payments" value={query.data ? num(query.data.total) : "…"} icon="fa-regular fa-file-lines" hint={status ? LABEL[status] : "Every status"} />
      </div>
      <Card>
        <div className="flex flex-wrap gap-3 mb-4 items-center">
          <Select value={status} onChange={(v) => set({ status: v, page: "" })} options={[["", "All statuses"], ...Object.entries(LABEL)]} />
          <p className="text-xs text-gray-400 ml-auto">Credits are added automatically once Cashfree confirms the payment.</p>
        </div>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table
              rows={query.data.payments}
              empty={<EmptyState icon="fa-solid fa-indian-rupee-sign" title="No payments yet" text="When a shop buys credits in the app it shows up here." />}
              columns={[
                { key: "createdAt", label: "When", render: (p) => dateTime(p.createdAt) },
                { key: "org", label: "Shop", render: (p) => (p.org ? <Link to={`/users/${p.org._id}`} className="font-semibold text-gray-800 hover:text-blue-600">{p.org.orgName || p.org.name}</Link> : <span className="text-gray-400">Deleted</span>) },
                { key: "orderId", label: "Order", render: (p) => <span className="font-mono text-[11px] text-gray-500">{p.orderId}</span> },
                { key: "mode", label: "Mode", render: (p) => <Badge tone={p.mode === "production" ? "dark" : "gray"}>{p.mode === "production" ? "Live" : "Test"}</Badge> },
                { key: "status", label: "Status", render: (p) => <Badge tone={TONE[p.status]}>{LABEL[p.status] || p.status}</Badge> },
                { key: "amount", label: "Amount", className: "text-right", render: (p) => <b>{rupees(p.amount)}</b> },
                { key: "credits", label: "Credits", className: "text-right", render: (p) => (p.status === "paid" ? <b className="text-emerald-600">+{num(p.credits)}</b> : <span className="text-gray-400">{num(p.credits)}</span>) },
              ]}
            />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      </Card>
    </>
  );
}
