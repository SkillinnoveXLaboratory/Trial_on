import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";

export default function Login() {
  const { signIn, notice } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { document.title = "Sign in · Drape Admin"; }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex">
      <div className="hidden lg:flex w-[44%] bg-[#1e1f29] text-white flex-col justify-between p-12 relative overflow-hidden">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#c8f169] text-[#0b0b0f] flex items-center justify-center"><i className="fa-solid fa-shirt" /></div>
          <span className="text-2xl font-bold tracking-tight">Drape</span>
        </div>
        <div>
          <h1 className="text-4xl font-bold leading-tight tracking-tight">AI virtual try-on,<br />run from one place.</h1>
          <p className="text-[#98a6ad] mt-4 max-w-md text-sm leading-relaxed">Manage shops and their credits, review garments, and switch the WearAct GPU servers on for working hours.</p>
          <div className="grid grid-cols-3 gap-3 mt-10 max-w-md">
            {[["fa-users", "Organisations"], ["fa-coins", "Credits"], ["fa-microchip", "GPU pool"]].map(([icon, label]) => (
              <div key={label} className="bg-[#272936] rounded-xl p-4">
                <i className={`fa-solid ${icon} text-[#c8f169]`} />
                <p className="text-xs mt-2 text-[#c9d1d9] font-semibold">{label}</p>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-[#50586c]">© {new Date().getFullYear()} SkillInnovex</p>
      </div>

      <div className="flex-1 flex items-center justify-center p-6 bg-[#f3f5f9]">
        <form onSubmit={submit} className="card w-full max-w-sm p-8">
          <div className="lg:hidden flex items-center gap-2 mb-6">
            <div className="w-8 h-8 rounded-full bg-[#1e1f29] text-[#c8f169] flex items-center justify-center"><i className="fa-solid fa-shirt text-xs" /></div>
            <span className="text-lg font-bold text-gray-800">Drape Admin</span>
          </div>
          <h2 className="text-xl font-bold text-gray-800">Sign in</h2>
          <p className="text-xs text-gray-400 mt-1 mb-6">Admin accounts only.</p>
          {notice && <div className="mb-4 text-xs bg-amber-50 border border-amber-100 text-amber-700 rounded-lg px-3 py-2">{notice}</div>}
          <label className="block mb-4">
            <span className="label">Email</span>
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <label className="block">
            <span className="label">Password</span>
            <div className="relative">
              <input className="input pr-10" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" onClick={() => setShow((s) => !s)} className="absolute inset-y-0 right-0 px-3 text-gray-400 hover:text-gray-600" aria-label={show ? "Hide password" : "Show password"}>
                <i className={`fa-regular ${show ? "fa-eye-slash" : "fa-eye"} text-sm`} />
              </button>
            </div>
          </label>
          {error && <p className="text-xs text-rose-500 mt-3">{error}</p>}
          <button type="submit" className="btn-primary w-full py-2.5 mt-6 text-sm" disabled={busy || !email || !password}>
            {busy && <i className="fa-solid fa-circle-notch fa-spin" />} Sign in
          </button>
          <p className="text-[11px] text-gray-400 mt-5 leading-relaxed">First admin? Run <code className="bg-gray-100 px-1 rounded">npm run create-admin</code> in the server folder.</p>
        </form>
      </div>
    </div>
  );
}
