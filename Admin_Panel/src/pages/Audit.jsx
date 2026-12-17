import { useState } from "react";
import { useApi } from "../lib/hooks";
import { dateTime } from "../lib/format";
import { Card, EmptyState, ErrorState, PageHeader, Pagination, Spinner, Table } from "../components/ui";

const ACTION_ICON = { user: "fa-user", credits: "fa-coins", request: "fa-hand-holding-dollar", product: "fa-shirt", settings: "fa-sliders", gpu: "fa-microchip" };

function details(d) {
  if (!d || typeof d !== "object") return "";
  return Object.entries(d).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
}

export default function Audit() {
  const [page, setPage] = useState(1);
  const query = useApi("/admin/audit", { page, limit: 40 }, { keepPrevious: true });
  return (
    <>
      <PageHeader title="Audit log" crumbs={[{ label: "System" }, { label: "Audit log" }]} />
      <Card>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table
              rows={query.data.items}
              empty={<EmptyState icon="fa-solid fa-clock-rotate-left" title="Nothing recorded yet" />}
              columns={[
                { key: "createdAt", label: "When", render: (a) => dateTime(a.createdAt) },
                { key: "actorName", label: "Who", render: (a) => <b className="text-gray-800">{a.actorName || "system"}</b> },
                { key: "action", label: "Action", render: (a) => <span className="inline-flex items-center gap-2"><i className={`fa-solid ${ACTION_ICON[a.action.split(".")[0]] || "fa-circle"} text-gray-400 w-4`} />{a.action}</span> },
                { key: "target", label: "Target", render: (a) => <code className="text-[11px] text-gray-500">{a.target || "—"}</code> },
                { key: "details", label: "Details", render: (a) => <span className="text-gray-500 line-clamp-2 max-w-md break-all" title={details(a.details)}>{details(a.details) || "—"}</span> },
                { key: "ip", label: "IP", render: (a) => <span className="text-gray-400">{a.ip || "—"}</span> },
              ]}
            />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
