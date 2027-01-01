import { Link } from "react-router-dom";
import { ArcElement, CategoryScale, Chart as ChartJS, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip } from "chart.js";
import { Doughnut, Line } from "react-chartjs-2";
import { useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { duration, num, ROLE_LABEL, usd } from "../lib/format";
import { Badge, EmptyState, ErrorState, PageHeader, Spinner, StatCard } from "../components/ui";

ChartJS.register(ArcElement, CategoryScale, LinearScale, PointElement, LineElement, Filler, Tooltip, Legend);
ChartJS.defaults.font.family = "Inter, ui-sans-serif, system-ui, sans-serif";
ChartJS.defaults.color = "#a1a1aa";

const ROLE_COLORS = { org: "#0a0a0a", admin: "#a1a1aa", super_admin: "#d4d4d8" };
const GPU_TEXT = {
  ready: "Ready for live try-on",
  busy: "Every GPU has a customer",
  starting: "Starting up",
  off: "Sleeping. Starts on the next live try-on",
  switched_off: "Switched off by an admin",
  unavailable: "Not set up yet",
};
const TOOLTIP = { backgroundColor: "#0a0a0a", titleFont: { weight: "600" }, padding: 10, cornerRadius: 8, displayColors: false };

// One track per day: finished live try-ons (grey) and failed ones (red) as dots.
function WeeklyRange({ weekly }) {
  const max = Math.max(4, ...weekly.flatMap((d) => [d.tryons, d.failed]));
  const step = Math.ceil(max / 6);
  const top = step * 6;
  const pct = (value) => `${(value / top) * 100}%`;
  return (
    <>
      <div className="space-y-4 py-1">
        {weekly.map((day) => {
          const low = Math.min(day.tryons, day.failed);
          const high = Math.max(day.tryons, day.failed);
          return (
            <div key={day.date} className="grid grid-cols-12 items-center text-[12px]" title={`${day.label}: ${day.tryons} live try-ons, ${day.failed} failed`}>
              <span className="col-span-2 sm:col-span-1 text-ink-muted">{day.label}</span>
              <div className="col-span-9 sm:col-span-10 relative px-1">
                <div className="range-bar w-full">
                  <div className="range-fill" style={{ left: pct(low), width: pct(high - low) }} />
                  <div className="range-dot bad" style={{ left: pct(day.failed) }} />
                  <div className="range-dot alt" style={{ left: pct(day.tryons) }} />
                </div>
              </div>
              <span className={`col-span-1 text-right font-medium ${day.failed ? "text-rose-600" : "text-ink-faint"}`}>{day.failed || "0"}</span>
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-12 pt-3 mt-3 border-t border-dashed border-line-strong text-[11px] text-ink-faint">
        <div className="col-span-2 sm:col-span-1" />
        <div className="col-span-9 sm:col-span-10 flex justify-between px-1">
          {Array.from({ length: 7 }, (_, i) => <span key={i}>{i * step}</span>)}
        </div>
        <span className="col-span-1 text-right">failed</span>
      </div>
    </>
  );
}

// "Your contacts" style shortcut card.
function Shortcut({ title, text, count, icon, to, action = "Open" }) {
  return (
    <div className="rounded-xl bg-gray-50 border border-line p-4 flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <div className="relative w-[72px] h-[52px]">
          <div className="absolute left-0 top-0 w-8 h-3 rounded-t-md bg-white border border-b-0 border-line" />
          <div className="absolute inset-x-0 bottom-0 top-2 rounded-lg rounded-tl-none bg-white border border-line flex items-center justify-center text-ink-faint"><i className={`${icon} text-[15px]`} /></div>
        </div>
        <span className="text-[12px] font-medium text-ink-muted bg-white border border-line rounded-md px-2 h-6 flex items-center">{count}</span>
      </div>
      <p className="text-[15px] font-semibold text-ink mt-4">{title}</p>
      <p className="text-[12px] text-ink-muted mt-1 leading-relaxed flex-1">{text}</p>
      <div className="flex items-center gap-2 mt-4">
        <Link to={to} className="btn-primary flex-1"><i className="fa-solid fa-arrow-up-right-from-square text-[11px]" /> {action}</Link>
      </div>
    </div>
  );
}

// Vast.ai prepaid credit: how long it lasts at the current GPU spend.
function vastHint(q) {
  if (q.isError) return "Could not read";
  const v = q.data;
  if (!v) return "Checking…";
  if (!v.configured) return "Vast key not set";
  if (v.error) return "Could not read";
  if (v.hoursLeft != null) return `About ${v.hoursLeft} h at ${usd(v.burnPerHour, 2)}/h now`;
  return "No GPU running";
}

export default function Dashboard() {
  const vast = useApi("/admin/gpu/credit", null, { refetchInterval: 60_000 });
  const { admin } = useAuth();
  const query = useApi("/admin/stats", null, { refetchInterval: 30000 });
  const d = query.data;
  const first = admin?.name?.split(" ")[0] || "there";
  const header = (
    <PageHeader
      title="Dashboard" heading={`Welcome back ${first}!`}
      actions={<>
        <button type="button" className="btn-light" onClick={() => window.dispatchEvent(new Event("admin:refresh"))}><i className={`fa-solid fa-rotate-right text-[11px] ${query.isFetching ? "fa-spin" : ""}`} /> Refresh</button>
        <Link to="/products" className="btn-primary"><i className="fa-solid fa-plus text-[11px]" /> Add garment</Link>
      </>}
    />
  );

  if (query.isPending) return <>{header}<Spinner /></>;
  if (query.isError) return <>{header}<ErrorState error={query.error} onRetry={() => query.refetch()} /></>;

  const roles = Object.keys(d.users.byRole);
  const totalUsers = roles.reduce((sum, role) => sum + d.users.byRole[role], 0);
  const gpu = d.gpu;
  const servers = gpu.servers || [];
  const running = servers.filter((s) => ["running", "loading"].includes(s.lastStatus) || s.intendedStatus === "running");
  const burn = running.reduce((sum, s) => sum + (s.pricePerHour || 0), 0);

  return (
    <>
      {header}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">
        <StatCard label="Try-ons this month" value={num(d.tryons.thisMonth)} icon="fa-regular fa-file-lines" change={d.tryons.change} hint="vs last month" to="/jobs" />
        <StatCard label="Credits used" value={num(d.credits.usedThisMonth)} icon="fa-regular fa-square-check" change={d.credits.change} hint="vs last month" to="/transactions" />
        <StatCard label="Vast.ai credit" value={vast.data?.credit != null ? usd(vast.data.credit, 2) : vast.isPending ? "…" : "—"} icon="fa-solid fa-wallet" hint={vastHint(vast)} to="/gpu" />
        <StatCard label="Credit requests" value={num(d.pendingRequests)} icon="fa-regular fa-clock" hint={d.pendingRequests ? "Waiting for you" : "All handled"} to="/credit-requests" />
      </div>

      <div className="grid grid-cols-12 gap-4 mb-4">
        <section className="card col-span-12 xl:col-span-7">
          <div className="flex items-center justify-between mb-4">
            <h2 className="card-title">Try-ons over time</h2>
            <span className="btn-light h-8 pointer-events-none"><i className="fa-regular fa-calendar text-[11px]" /> Last 7 days</span>
          </div>
          <div className="h-60">
            <Line
              data={{
                labels: d.weekly.map((w) => w.label),
                datasets: [
                  { label: "Live try-ons", data: d.weekly.map((w) => w.tryons), borderColor: "#a1a1aa", backgroundColor: "rgba(10,10,10,0.04)", fill: true, tension: 0.45, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 },
                  { label: "Failed", data: d.weekly.map((w) => w.failed), borderColor: "#0a0a0a", borderDash: [5, 4], tension: 0.45, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 },
                ],
              }}
              options={{
                responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
                plugins: { legend: { position: "bottom", align: "start", labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 12 } } }, tooltip: TOOLTIP },
                scales: { x: { grid: { display: false }, border: { display: false }, ticks: { font: { size: 12 } } }, y: { beginAtZero: true, border: { display: false }, ticks: { precision: 0, font: { size: 12 } }, grid: { color: "#f1f1f2" } } },
              }}
            />
          </div>
        </section>

        <section className="card col-span-12 xl:col-span-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="card-title">Live try-on GPUs</h2>
            <Link to="/gpu" className="btn-light h-8">Manage <i className="fa-solid fa-arrow-right text-[10px]" /></Link>
          </div>
          <div className="flex items-center gap-3 p-3 rounded-lg border border-line">
            <div className="icon-tile w-10 h-10 text-ink"><i className="fa-solid fa-microchip" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-ink">{GPU_TEXT[gpu.state] || gpu.state}</p>
              <p className="text-[12px] text-ink-muted">{gpu.state === "starting" ? `About ${duration(gpu.etaSeconds)} left · ` : ""}{gpu.queue ? `${gpu.queue} waiting` : "No one waiting"}</p>
            </div>
            <Badge status={gpu.state} />
          </div>
          <div className="grid grid-cols-3 gap-2 my-3 text-center">
            {[["GPUs", num(servers.length)], ["Running", num(running.length)], ["Cost now", `${usd(burn, 2)}/h`]].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-gray-50 py-2.5"><p className="text-[11px] text-ink-muted">{k}</p><p className="text-[15px] font-semibold text-ink mt-0.5">{v}</p></div>
            ))}
          </div>
          <div className="space-y-1.5 mt-auto">
            {servers.slice(0, 4).map((s) => (
              <div key={s._id} className="flex items-center justify-between gap-3 h-11 px-3 rounded-lg bg-gray-50 text-[13px]">
                <span className="flex items-center gap-2.5 min-w-0"><i className="fa-regular fa-hard-drive text-ink-faint" /><span className="truncate text-ink font-medium">{s.label}</span><span className="text-ink-muted truncate hidden sm:inline">{s.gpuName}</span></span>
                <Badge status={s.lastStatus} />
              </div>
            ))}
            {!servers.length && <p className="text-[12px] text-ink-muted">No GPU yet. Add one on the GPU servers page.</p>}
          </div>
        </section>
      </div>

      <section className="card mb-4">
        <div className="flex items-center justify-between mb-4">
          <h2 className="card-title">Shortcuts</h2>
          <span className="text-[12px] text-ink-muted">{d.users.newThisMonth} new organisation{d.users.newThisMonth === 1 ? "" : "s"} this month</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <Shortcut title="Organisations" text="Shops using TryonInteraktv: credits, status and their try-ons." count={`${num(d.users.orgsActive)} active`} icon="fa-regular fa-building" to="/users?role=org" />
          <Shortcut title="Credit requests" text="Top-ups shops asked for. Approve after payment." count={`${num(d.pendingRequests)} waiting`} icon="fa-regular fa-envelope" to="/credit-requests" action="Review" />
          <Shortcut title="Garment catalogue" text="Garments customers can try on live." count={`${num(d.products)} items`} icon="fa-solid fa-shirt" to="/products" />
          <Shortcut title="GPU servers" text="Add GPUs to serve more customers at the same time." count={`${num(servers.length)} GPU${servers.length === 1 ? "" : "s"}`} icon="fa-solid fa-microchip" to="/gpu" />
        </div>
      </section>

      <div className="grid grid-cols-12 gap-4">
        <section className="card col-span-12 md:col-span-5 flex flex-col">
          <div className="flex items-center justify-between">
            <h2 className="card-title">Users by role</h2>
            {d.users.orgsSuspended ? <Link to="/users?status=suspended"><Badge tone="rose">{d.users.orgsSuspended} suspended</Badge></Link> : <Badge tone="green">None suspended</Badge>}
          </div>
          <div className="relative flex items-center justify-center my-4 h-44">
            {totalUsers ? (
              <Doughnut
                data={{ labels: roles.map((r) => ROLE_LABEL[r] || r), datasets: [{ data: roles.map((r) => d.users.byRole[r]), backgroundColor: roles.map((r) => ROLE_COLORS[r] || "#e6e6e8"), borderWidth: 0, hoverOffset: 4 }] }}
                options={{ cutout: "80%", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: TOOLTIP } }}
              />
            ) : <EmptyState icon="fa-regular fa-user" title="No users yet" />}
            {totalUsers > 0 && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[12px] text-ink-muted">Total</span>
                <span className="text-[24px] font-semibold text-ink tracking-[-0.02em]">{num(totalUsers)}</span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12px] text-ink-muted">
            {roles.map((r) => <span key={r} className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: ROLE_COLORS[r] || "#e6e6e8" }} />{ROLE_LABEL[r] || r} <b className="text-ink font-semibold">{d.users.byRole[r]}</b></span>)}
          </div>
        </section>

        <section className="card col-span-12 md:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="card-title">Weekly performance</h2>
            <div className="flex items-center gap-4 text-[12px] text-ink-muted">
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-ink-faint" />Live try-ons</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#e5484d]" />Failed</span>
            </div>
          </div>
          <WeeklyRange weekly={d.weekly} />
          <p className="text-[12px] text-ink-muted mt-4">All time: {num(d.tryons.byKind.video || 0)} live try-ons</p>
        </section>
      </div>
    </>
  );
}
