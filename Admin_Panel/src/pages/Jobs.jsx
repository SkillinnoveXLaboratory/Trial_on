import { Link, useSearchParams } from "react-router-dom";
import { useApi } from "../lib/hooks";
import { dateTime } from "../lib/format";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Select, Spinner, Table } from "../components/ui";

export default function Jobs() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") || "";
  const kind = params.get("kind") || "";
  const page = Number(params.get("page") || 1);
  const query = useApi("/admin/jobs", { status, kind, page, limit: 30 }, { keepPrevious: true, refetchInterval: 15000 });
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader title="Try-on jobs" crumbs={[{ label: "Operations" }, { label: "Try-on jobs" }]} />
      <Card>
        <div className="flex flex-wrap gap-3 mb-4">
          <Select value={kind} onChange={(v) => set({ kind: v, page: "" })} options={[["", "Photo + live"], ["photo", "Photo"], ["video", "Live video"]]} />
          <Select value={status} onChange={(v) => set({ status: v, page: "" })} options={[["", "Any status"], ["queued", "Queued"], ["starting_gpu", "Starting GPU"], ["processing", "Processing"], ["done", "Done"], ["failed", "Failed"]]} />
          <p className="text-xs text-gray-400 ml-auto self-center">Refreshes every 15 s. Photos and videos are never stored here.</p>
        </div>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table
              rows={query.data.jobs}
              empty={<EmptyState icon="fa-solid fa-wand-magic-sparkles" title="No try-ons" />}
              columns={[
                { key: "createdAt", label: "When", render: (j) => dateTime(j.createdAt) },
                { key: "who", label: "Who", render: (j) => (j.org ? <Link to={`/users/${j.org._id}`} className="font-semibold text-gray-800 hover:text-blue-600">{j.org.orgName || j.org.name}</Link> : <span className="text-gray-400">Guest</span>) },
                { key: "kind", label: "Kind", render: (j) => <Badge tone={j.kind === "video" ? "amber" : "blue"}>{j.kind === "video" ? "Live" : "Photo"}</Badge> },
                { key: "productName", label: "Garment", render: (j) => j.productName || "—" },
                { key: "provider", label: "Engine", render: (j) => <span className="text-gray-500">{j.provider || "—"}</span> },
                { key: "ms", label: "Time", render: (j) => (j.ms ? `${(j.ms / 1000).toFixed(1)} s` : "—") },
                { key: "cost", label: "Credits", render: (j) => (j.org ? `${j.cost}${j.refunded ? " ↩" : ""}` : "—") },
                { key: "status", label: "Status", render: (j) => <div><Badge status={j.status} />{j.error && <p className="text-[10px] text-rose-500 mt-1 max-w-[16rem] line-clamp-2" title={j.error}>{j.error}</p>}</div> },
              ]}
            />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      </Card>
    </>
  );
}
