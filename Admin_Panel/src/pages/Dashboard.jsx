import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArcElement, BarElement, CategoryScale, Chart as ChartJS, Legend, LinearScale, Tooltip } from "chart.js";
import { Bar, Doughnut } from "react-chartjs-2";
import { useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { duration, num, ROLE_LABEL, usd } from "../lib/format";
import { Badge, EmptyState, ErrorState, MiniStat, PageHeader, Spinner, StatCard } from "../components/ui";

ChartJS.register(ArcElement, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

const ROLE_COLORS = { org: "#2563eb", admin: "#f59e0b", super_admin: "#10b981" };
const GPU_TEXT = {
  ready: "Ready for live try-on",
  busy: "Making a try-on video",
  starting: "Starting up",
  off: "Sleeping. Starts on the next live try-on",
  switched_off: "Switched off by an admin",
  unavailable: "Not set up yet",
};

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center space-x-4 text-xs font-medium text-gray-500 pt-2 border-t border-gray-100">
      <div className="flex items-center space-x-1.5"><i className="fa-regular fa-calendar text-gray-400" /><span>{now.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" })}</span></div>
      <div className="flex items-center space-x-1.5"><i className="fa-regular fa-clock text-gray-400" /><span>{now.toLocaleTimeString("en-IN")}</span></div>
    </div>
  );
}

const greetingWord = () => {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning," : hour < 17 ? "Good day," : "Good evening,";
};

// "Weekly Performance Insights": one track per day, photo try-ons (blue) and live try-ons (amber) as dots.
function WeeklyRange({ weekly }) {
  const max = Math.max(4, ...weekly.flatMap((d) => [d.photo, d.video]));
  const step = Math.ceil(max / 6);
  const top = step * 6;
  const pct = (value) => `${(value / top) * 100}%`;
  return (
    <>
      <div className="space-y-4 py-2">
        {weekly.map((day) => {
          const low = Math.min(day.photo, day.video);
          const high = Math.max(day.photo, day.video);
          return (
            <div key={day.date} className="grid grid-cols-12 items-center text-xs" title={`${day.label}: ${day.photo} photo, ${day.video} live, ${day.failed} failed`}>
              <span className="col-span-2 sm:col-span-1 font-medium text-gray-400">{day.label}</span>
              <div className="col-span-9 sm:col-span-10 relative px-1">
                <div className="range-bar w-full">
                  <div className="range-fill" style={{ left: pct(low), width: pct(high - low) }} />
                  <div className="range-dot" style={{ left: pct(day.photo) }} />
                  <div className="range-dot alt" style={{ left: pct(day.video) }} />
                </div>
              </div>
              <span className={`col-span-1 text-right font-semibold ${day.failed ? "text-rose-500" : "text-gray-300"}`}>{day.failed || "0"}</span>
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-12 pt-3 border-t border-dashed border-gray-200 text-xs text-gray-400 font-medium">
        <div className="col-span-2 sm:col-span-1" />
        <div className="col-span-9 sm:col-span-10 flex justify-between px-1">
          {Array.from({ length: 7 }, (_, i) => <span key={i}>{i * step}</span>)}
        </div>
        <span className="col-span-1 text-right">failed</span>
      </div>
    </>
  );
}

export default function Dashboard() {
  const { admin } = useAuth();
  const query = useApi("/admin/stats", null, { refetchInterval: 30000 });
  const d = query.data;

  if (query.isPending) return <><PageHeader title="Dashboard" crumbs={[{ label: "Dashboard" }]} /><Spinner /></>;
  if (query.isError) return <><PageHeader title="Dashboard" crumbs={[{ label: "Dashboard" }]} /><ErrorState error={query.error} onRetry={() => query.refetch()} /></>;

  const roles = Object.keys(d.users.byRole);
  const totalUsers = roles.reduce((sum, role) => sum + d.users.byRole[role], 0);
  const todo = [
    ["Credit requests waiting", d.pendingRequests, "/credit-requests"],
    ["Organisations active", d.users.orgsActive, "/users?role=org"],
    ["Garments in catalogue", d.products, "/products"],
  ];
  const gpu = d.gpu;
  const running = (gpu.servers || []).filter((s) => ["running", "loading"].includes(s.lastStatus) || s.intendedStatus === "running");
  const burn = running.reduce((sum, s) => sum + (s.pricePerHour || 0), 0);

  return (
    <>
      <PageHeader title="Dashboard" crumbs={[{ label: "Dashboard" }, { label: "Overview" }]} />
      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-12 xl:col-span-7 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="card flex flex-col justify-between relative overflow-hidden">
            <div>
              <span className="card-label">{greetingWord()}</span>
              <h2 className="text-xl font-bold text-gray-800 mt-0.5">{admin?.name?.split(" ")[0]}!</h2>
            </div>
            <div className="my-4 flex items-center justify-between gap-3">
              <div className="space-y-1 text-xs min-w-0">
                {todo.map(([label, count, to]) => (
                  <Link key={label} to={to} className="flex items-center gap-2 text-gray-500 hover:text-blue-600">
                    <span className={`font-bold ${count ? "text-blue-600" : "text-gray-300"}`}>{count}</span><span className="truncate">{label}</span>
                  </Link>
                ))}
              </div>
              <div className="relative w-28 h-20 bg-indigo-50 rounded-lg flex items-center justify-center flex-shrink-0">
                <i className="fa-solid fa-shirt text-indigo-500 text-4xl" />
                <i className="fa-solid fa-wand-magic-sparkles text-indigo-700 text-sm absolute -right-1 -bottom-1 bg-white p-1.5 rounded-full shadow" />
              </div>
            </div>
            <Clock />
          </div>
          <StatCard label="Try-ons" value={num(d.tryons.thisMonth)} icon="fa-solid fa-wand-magic-sparkles" change={d.tryons.change} hint="Since last month" to="/jobs" />
          <StatCard label="Credits used" value={num(d.credits.usedThisMonth)} icon="fa-solid fa-coins" tone="amber" change={d.credits.change} hint="Since last month" to="/transactions" />
          <StatCard label="Credits issued" value={num(d.credits.issuedThisMonth)} icon="fa-solid fa-hand-holding-dollar" tone="green" hint="Top-ups + welcome, this month" to="/credit-requests" />
        </div>

        <div className="col-span-12 md:col-span-6 xl:col-span-5 card flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <h2 className="card-title">Users by Role</h2>
            <button type="button" onClick={() => query.refetch()} className="px-2.5 py-1 text-xs text-gray-500 border border-gray-200 rounded hover:bg-gray-50 flex items-center space-x-1.5 transition-colors">
              <i className={`fa-solid fa-rotate text-[10px] ${query.isFetching ? "fa-spin" : ""}`} /><span>Refresh</span>
            </button>
          </div>
          <div className="relative flex items-center justify-center my-4 h-48">
            {totalUsers ? (
              <Doughnut
                data={{ labels: roles.map((r) => ROLE_LABEL[r] || r), datasets: [{ data: roles.map((r) => d.users.byRole[r]), backgroundColor: roles.map((r) => ROLE_COLORS[r] || "#94a3b8"), borderWidth: 0, hoverOffset: 4 }] }}
                options={{ cutout: "78%", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }}
              />
            ) : <EmptyState icon="fa-solid fa-users" title="No users yet" />}
            {totalUsers > 0 && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-xs text-gray-400 font-medium">Total</span>
                <span className="text-xl font-bold text-gray-800">{num(totalUsers)}</span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-gray-500 mb-3">
            {roles.map((r) => <span key={r} className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: ROLE_COLORS[r] || "#94a3b8" }} />{ROLE_LABEL[r] || r} <b className="text-gray-700">{d.users.byRole[r]}</b></span>)}
          </div>
          <div className="flex justify-center border-t border-dashed border-gray-200 pt-3">
            {d.users.orgsSuspended ? (
              <Link to="/users?status=suspended" className="px-3 py-1 bg-rose-50 text-rose-500 rounded-full text-xs font-bold tracking-wide flex items-center space-x-1"><i className="fa-solid fa-ban text-[10px]" /><span>{d.users.orgsSuspended} SUSPENDED</span></Link>
            ) : (
              <span className="px-3 py-1 bg-emerald-50 text-emerald-600 rounded-full text-xs font-bold tracking-wide flex items-center space-x-1"><i className="fa-solid fa-star text-[10px]" /><span>{d.users.newThisMonth} NEW THIS MONTH</span></span>
            )}
          </div>
        </div>

        <div className="col-span-12 xl:col-span-7 card">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="card-title">Weekly Performance Insights</h2>
            <div className="flex items-center gap-4 text-xs text-gray-500">
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#2563eb]" />Photo try-on</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#f59e0b]" />Live try-on</span>
            </div>
          </div>
          <WeeklyRange weekly={d.weekly} />
        </div>

        <div className="col-span-12 md:col-span-6 xl:col-span-5 card flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="card-title">Live try-on GPU</h2>
            <Link to="/gpu" className="text-xs font-semibold text-blue-600 hover:underline">Manage <i className="fa-solid fa-arrow-right text-[10px]" /></Link>
          </div>
          <div className="flex items-center gap-3 p-3 rounded-lg bg-[#1e1f29] text-white">
            <div className="w-10 h-10 rounded-lg bg-[#272936] flex items-center justify-center"><i className="fa-solid fa-microchip text-[#c8f169]" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">{GPU_TEXT[gpu.state] || gpu.state}</p>
              <p className="text-[11px] text-[#98a6ad]">
                {gpu.state === "starting" ? `About ${duration(gpu.etaSeconds)} left · ` : ""}{gpu.queue ? `${gpu.queue} in queue` : "Queue empty"}
              </p>
            </div>
            <Badge status={gpu.state} />
          </div>
          <div className="grid grid-cols-3 gap-4 my-4">
            <MiniStat label="Servers" value={num((gpu.servers || []).length)} icon="fa-solid fa-server" tone="text-blue-500" />
            <MiniStat label="Running" value={num(running.length)} icon="fa-solid fa-power-off" tone="text-emerald-500" />
            <MiniStat label="Cost now" value={`${usd(burn, 2)}/h`} icon="fa-solid fa-dollar-sign" tone="text-amber-500" />
          </div>
          <div className="space-y-2 mt-auto">
            {(gpu.servers || []).slice(0, 4).map((s) => (
              <div key={s._id} className="flex items-center justify-between text-xs border-t border-gray-50 pt-2">
                <span className="truncate text-gray-600"><b className="text-gray-800">{s.label}</b> · {s.gpuName}</span>
                <Badge status={s.lastStatus} />
              </div>
            ))}
            {!gpu.servers?.length && <p className="text-xs text-gray-400">No GPU servers yet. Rent one from the GPU servers page.</p>}
          </div>
        </div>

        <div className="col-span-12 card">
          <div className="flex items-center justify-between mb-4">
            <h2 className="card-title">Try-ons this week</h2>
            <span className="text-xs text-gray-400">All time: {num(d.tryons.byKind.photo || 0)} photo · {num(d.tryons.byKind.video || 0)} live</span>
          </div>
          <div className="h-56">
            <Bar
              data={{
                labels: d.weekly.map((w) => w.label),
                datasets: [
                  { label: "Photo", data: d.weekly.map((w) => w.photo), backgroundColor: "#2563eb", borderRadius: 4, maxBarThickness: 26 },
                  { label: "Live", data: d.weekly.map((w) => w.video), backgroundColor: "#f59e0b", borderRadius: 4, maxBarThickness: 26 },
                  { label: "Failed", data: d.weekly.map((w) => w.failed), backgroundColor: "#f43f5e", borderRadius: 4, maxBarThickness: 26 },
                ],
              }}
              options={{
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } } },
                scales: { x: { grid: { display: false }, ticks: { font: { size: 11 } } }, y: { beginAtZero: true, ticks: { precision: 0, font: { size: 11 } }, grid: { color: "#f1f5f9" } } },
              }}
            />
          </div>
        </div>
      </div>
    </>
  );
}
