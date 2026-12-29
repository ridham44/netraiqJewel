// The app's frame (from NetraIQ WorkPass App.tsx): sidebar with the pages, light / dark theme, PIN lock (English only).
import { useEffect, useRef, useState } from "react";
import { usePrefs } from "@/lib/prefs";
import { api, send, usePath } from "@/lib/data";
import type { UiKey } from "@/lib/i18n";
import Icon, { type IconName } from "@/components/ui/Icon";
import Button from "@/components/ui/Button";
import CamerasPage from "@/pages/Cameras";
import LivePage from "@/pages/Live";
import StaffPage from "@/pages/Staff";
import SetupPage from "@/pages/Setup";
import CountersPage from "@/pages/Counters";
import NotificationsPage from "@/pages/Notifications";
import { useToast } from "@/components/ui/Toast";

const LINKS: { href: string; label: UiKey; hint: UiKey; icon: IconName }[] = [
  { href: "/live", label: "jgLive", hint: "jgLiveHint", icon: "activity" },
  { href: "/notifications", label: "jgNotifications", hint: "jgNotificationsHint", icon: "bell" },
  { href: "/counters", label: "jgCounters", hint: "jgCountersHint", icon: "layers" },
  { href: "/staff", label: "staff", hint: "staffHint", icon: "userCheck" },
  { href: "/cameras", label: "cameras", hint: "camerasHint", icon: "grid" },
  { href: "/setup", label: "setup", hint: "setupHint", icon: "settings" },
];

function PrefSwitches() {
  const { t, theme, setTheme } = usePrefs();
  const btn = "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[12px] font-medium transition-colors";
  const on = "bg-panel text-fg shadow-sm ring-1 ring-line", off = "text-muted hover:text-fg";
  return (
    <div className="space-y-2">
      <div role="group" aria-label={t("theme")} className="flex gap-0.5 rounded-[10px] border border-line bg-subtle p-0.5">
        <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")} className={`${btn} ${theme === "light" ? on : off}`}><Icon name="sun" size={13} />{t("light")}</button>
        <button type="button" aria-pressed={theme === "dark"} onClick={() => setTheme("dark")} className={`${btn} ${theme === "dark" ? on : off}`}><Icon name="moon" size={13} />{t("dark")}</button>
      </div>
    </div>
  );
}

function LockScreen({ onOpen }: { onOpen: () => void }) {
  const { t } = usePrefs();
  const [pin, setPin] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await send("POST", "/api/unlock", { pin });
    setBusy(false);
    if (r.ok) onOpen(); else { setErr(r.data.error ?? t("lkWrong")); setPin(""); }
  };
  return (
    <div className="grid min-h-screen place-items-center p-6">
      <form className="card w-full max-w-sm space-y-4 p-6 text-center" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <img src="./netraiq-mark.png" alt="" className="mx-auto h-12" />
        <h1 className="text-lg font-bold">NetraIQ Jewel</h1>
        <p className="text-sm text-muted">{t("lkEnter")}</p>
        <input autoFocus className="field w-full text-center text-2xl tracking-[0.5em]" type="password" inputMode="numeric" maxLength={8}
          value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, "")); setErr(""); }} aria-label="PIN" />
        {err && <p className="text-sm text-bad">{err}</p>}
        <Button className="w-full" icon="check" loading={busy} type="submit">{t("lkOpen")}</Button>
      </form>
    </div>
  );
}

export default function App() {
  const { t } = usePrefs();
  const path = usePath();
  const [lock, setLock] = useState<{ locked: boolean; has_pin: boolean } | null>(null);
  const unread = useNotificationWatch(!!lock && !lock.locked);
  useEffect(() => {
    api<{ locked: boolean; has_pin: boolean }>("/api/lock").then(setLock);
    const f = () => setLock((l) => ({ has_pin: true, ...(l ?? {}), locked: true }));
    window.addEventListener("netraiq-locked", f);
    return () => window.removeEventListener("netraiq-locked", f);
  }, []);
  if (!lock) return null;
  if (lock.locked) return <LockScreen onOpen={() => setLock({ ...lock, locked: false })} />;

  const page = path.startsWith("/notifications") ? <NotificationsPage /> : path.startsWith("/counters") ? <CountersPage /> : path.startsWith("/staff") ? <StaffPage /> : path.startsWith("/setup") ? <SetupPage />
    : path.startsWith("/cameras") ? <CamerasPage /> : <LivePage />;
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-line bg-panel">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="grid h-10 shrink-0 place-items-center rounded-xl bg-white px-1.5 shadow-sm"><img src="./netraiq-mark.png" alt="" className="h-7 w-auto" /></span>
          <span className="leading-tight"><span className="block text-[15px] font-extrabold tracking-tight">NetraIQ Jewel</span>
            <span className="block text-[11px] text-muted">{t("brandSub")}</span></span>
        </div>
        <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
          {LINKS.map((l) => {
            const on = path.startsWith(l.href) || (l.href === "/live" && path === "/");
            return (
              <a key={l.href} href={`#${l.href}`} aria-current={on ? "page" : undefined} title={t(l.hint)}
                className={`group flex items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-all duration-200 ${
                  on ? "bg-[var(--sb-active-bg)] font-semibold text-[var(--sb-active-fg)] shadow-lg shadow-black/20" : "text-muted hover:translate-x-0.5 hover:bg-subtle hover:text-fg"}`}>
                <Icon name={l.icon} size={17} className={on ? "" : "opacity-70"} /><span className="flex-1">{t(l.label)}</span>
                {l.href === "/notifications" && unread > 0 && <span className="rounded-full bg-bad px-1.5 text-[11px] font-bold leading-5 text-white">{unread > 99 ? "99+" : unread}</span>}
              </a>);
          })}
        </nav>
        <div className="space-y-3 p-4">
          <div className="flex items-center gap-2 rounded-xl border border-line bg-subtle/60 p-3 text-xs text-muted">
            <Icon name="wifiOff" size={15} /><span>{t("offlineBadge")}</span>
          </div>
          <button type="button" onClick={() => window.location.reload()} title="Load this page again (the cameras keep being watched)"
            className="flex w-full items-center justify-center gap-2 rounded-[10px] border border-line px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-subtle hover:text-fg">
            <Icon name="refresh" size={15} />Refresh</button>
          <PrefSwitches />
          {lock.has_pin && <button type="button" onClick={async () => { await send("POST", "/api/lock"); setLock({ ...lock, locked: true }); }}
            className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium text-muted hover:bg-subtle hover:text-fg">
            <Icon name="shield" size={17} className="text-faint" />{t("lkLock")}</button>}
        </div>
      </aside>
      <div className="pl-64">
        <main className="mx-auto w-full max-w-[1500px] px-6 py-6 lg:px-8 lg:py-8">{page}</main>
      </div>
    </>
  );
}

/** Unread notifications for the menu badge; a new alarm or warning shows a popup and plays a short alarm sound (Setup). */
function useNotificationWatch(active: boolean): number {
  const toast = useToast();
  const [unread, setUnread] = useState(0);
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const poll = async () => {
      const s = await api<{ unread: number; sound: boolean; latest: { id: string; level: string; title: string; counter_name: string | null; at: string } | null }>("/api/notifications/summary");
      if (!live || !s) return;
      setUnread(s.unread);
      const id = s.latest?.id ?? null;
      if (last.current !== undefined && id && id !== last.current && s.latest && (s.latest.level === "alarm" || s.latest.level === "warning")) {
        toast(s.latest.level === "alarm" ? "error" : "info", `${s.latest.level === "alarm" ? "ALARM" : "Warning"}: ${s.latest.title}`,
          `${s.latest.counter_name ?? ""} · open Notifications to see the clip`);
        if (s.sound) beep(s.latest.level === "alarm" ? 3 : 1);
      }
      last.current = id;
    };
    poll();
    const i = setInterval(poll, 3000);
    return () => { live = false; clearInterval(i); };
  }, [active, toast]);
  return unread;
}

/** A short two-tone alarm made in the page (no sound file, nothing downloaded). */
function beep(times: number) {
  try {
    const ctx = new AudioContext();
    for (let i = 0; i < times * 2; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + i * 0.22;
      o.frequency.value = i % 2 ? 660 : 880;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
      o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + 0.21);
    }
    setTimeout(() => void ctx.close(), times * 500 + 300);
  } catch { /* no audio device */ }
}
