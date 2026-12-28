// Notifications: every alarm, warning, clip saved by staff and system notice, by category. Opening one shows its
// evidence (clips from both cameras, face photo, timeline) and lets the manager mark it real or false. The system
// never accuses anybody: the manager decides (design section 3).
import { useCallback, useEffect, useMemo, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button from "@/components/ui/Button";
import Badge, { type Tone } from "@/components/ui/Badge";
import Icon, { type IconName } from "@/components/ui/Icon";
import Segmented from "@/components/ui/Segmented";
import Switch from "@/components/ui/Switch";
import { Card } from "@/components/ui/Card";
import { Alert, EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { api, media, send, usePath } from "@/lib/data";
import { usePrefs } from "@/lib/prefs";

export type Level = "alarm" | "warning" | "manual" | "system";
type Category = { key: string; level: Level; title: string; hint: string; count: number; unread: number; open: number };
type Clip = { role: "overhead" | "face"; file: string; seconds: number; keep: boolean };
type Mark = { kind: "hands" | "person" | "piece"; box: [number, number, number, number] };
export type Note = { id: string; level: Level; category: string; category_title: string; counter_id: string | null; counter_name: string | null;
  ts: number; at: string; title: string; detail: string | null; timeline: { ts: number; text: string }[]; face_photo: string | null;
  frame_photo: string | null; marks: Mark[]; person_track: number | null; status: "new" | "seen" | "reviewed"; seen_at: string | null; resolved_at: string | null;
  review: { verdict: "real" | "false" | "unsure"; note: string | null; at: string } | null; clips: Clip[] };
type Data = { items: Note[]; categories: Category[]; summary: { unread: number; alarms: number; warnings: number }; counters: { id: string; name: string }[];
  from: string; to: string; first_day: string | null };

export const LEVEL: Record<Level, { label: string; group: string; tone: Tone; icon: IconName }> = {
  alarm: { label: "Alarm", group: "Alarms", tone: "bad", icon: "alert" },
  warning: { label: "Warning", group: "Warnings (check the clip)", tone: "warn", icon: "eye" },
  manual: { label: "Clip", group: "Clips saved by staff", tone: "accent", icon: "record" },
  system: { label: "System", group: "System", tone: "neutral", icon: "cpu" },
};
const VERDICT: Record<string, { label: string; tone: Tone }> = {
  real: { label: "Real theft", tone: "bad" }, false: { label: "False alarm", tone: "good" }, unsure: { label: "Not sure", tone: "warn" },
};
const when = (at: string) => new Date(at.replace(" ", "T")).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const evid = (rel: string) => media(`/events/${rel}`);

export default function NotificationsPage() {
  const toast = useToast();
  const [d, setD] = useState<Data | null>(null);
  const [cat, setCat] = useState<string>("");
  const today = new Date().toLocaleDateString("en-CA");
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toLocaleDateString("en-CA"));
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState("all");
  const [counter, setCounter] = useState("");
  const path = usePath();
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const m = /^\/notifications\/([\w.-]+)$/.exec(path); if (m) setOpen(m[1]); }, [path]);   // #/notifications/<id> opens one

  const query = useMemo(() => {
    const q = new URLSearchParams({ from, to });
    if (cat) q.set("category", cat);
    if (status !== "all") q.set("status", status);
    if (counter) q.set("counter", counter);
    return `/api/notifications?${q}`;
  }, [cat, from, to, status, counter]);
  const load = useCallback(async () => { const x = await api<Data>(query); if (x) setD(x); }, [query]);
  useEffect(() => { load(); const i = setInterval(load, 4000); return () => clearInterval(i); }, [load]);

  const note = d?.items.find((n) => n.id === open) ?? null;
  const show = async (n: Note) => {
    setOpen(n.id);
    if (n.status === "new") { await send("POST", "/api/notifications/seen", { ids: [n.id] }); load(); }
  };
  const readAll = async () => { await send("POST", "/api/notifications/seen", { all: true, category: cat || undefined }); toast("success", "Marked as read"); load(); };

  const groups = (["alarm", "warning", "manual", "system"] as Level[]).map((lv) => ({ lv, cats: (d?.categories ?? []).filter((c) => c.level === lv) }));
  const total = (d?.categories ?? []).reduce((a, c) => a + c.count, 0);
  const openReviews = (d?.categories ?? []).reduce((a, c) => a + c.open, 0);
  const curCat = d?.categories.find((c) => c.key === cat);

  return (
    <div className="space-y-6">
      <PageHeader title="Notifications" icon="bell" eyebrow="Alarms, warnings and clips"
        description="Everything the counters flagged, by category. Open one to see the clips from both cameras, the customer's face photo and what happened when. The system never accuses anybody: you decide if it was real."
        actions={<Button variant="outline" icon="check" onClick={readAll} disabled={!d?.summary.unread}>Mark {cat ? "category" : "all"} as read</Button>}
        meta={d && <>
          <MetaChip><Icon name="bell" size={13} />{d.summary.unread} unread</MetaChip>
          <MetaChip><Icon name="alert" size={13} />{d.summary.alarms} new alarms</MetaChip>
          <MetaChip><Icon name="eye" size={13} />{openReviews} waiting for review</MetaChip></>} />

      <div className="grid gap-5 lg:grid-cols-[270px_1fr]">
        {/* ---------------------------------------------- categories */}
        <Card className="h-fit p-3">
          <CatButton active={!cat} onClick={() => setCat("")} dot="neutral" title="All notifications" count={total} unread={d?.summary.unread ?? 0} />
          {groups.map(({ lv, cats }) => (
            <div key={lv} className="mt-3">
              <p className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-muted"><Icon name={LEVEL[lv].icon} size={12} />{LEVEL[lv].group}</p>
              {cats.map((c) => <CatButton key={c.key} active={cat === c.key} onClick={() => setCat(c.key)} dot={LEVEL[c.level].tone} title={c.title}
                count={c.count} unread={c.unread} hint={c.hint} />)}
            </div>))}
        </Card>

        {/* ---------------------------------------------- list */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <DateRange from={from} to={to} max={today} min={d?.first_day ?? undefined} onChange={(a, b) => { setFrom(a); setTo(b); }} />
            <Segmented label="Show" value={status} onChange={setStatus} options={[{ value: "all", label: "All" }, { value: "unread", label: "Unread" }, { value: "unreviewed", label: "To review" }]} />
            {(d?.counters.length ?? 0) > 1 && <select className="field !py-1.5 text-sm" value={counter} onChange={(e) => setCounter(e.target.value)} aria-label="Counter">
              <option value="">All counters</option>{d!.counters.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>}
          </div>
          {curCat && <Alert tone="info" icon={LEVEL[curCat.level].icon} title={curCat.title}>{curCat.hint}</Alert>}
          {!d ? <Skeleton className="h-64" />
            : !d.items.length ? <Card><EmptyState icon="bell" title="No notifications here" description={cat ? "Nothing in this category on the chosen dates." : "Nothing flagged on the chosen dates. Alarms and warnings appear here as soon as a counter raises them."} /></Card>
            : <Card className="overflow-hidden"><ul className="divide-y divide-line">{d.items.map((n) => <Row key={n.id} n={n} active={open === n.id} onOpen={() => show(n)} />)}</ul></Card>}
        </div>
      </div>
      {note && <Detail n={note} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function CatButton({ active, onClick, dot, title, count, unread, hint }: { active: boolean; onClick: () => void; dot: Tone; title: string; count: number; unread: number; hint?: string }) {
  const color: Record<Tone, string> = { bad: "bg-bad", warn: "bg-warn", accent: "bg-accent", neutral: "bg-faint", good: "bg-good", purple: "bg-accent" };
  return (
    <button type="button" onClick={onClick} aria-pressed={active} title={hint}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${active ? "bg-tint font-semibold ring-1 ring-accent/40" : "hover:bg-subtle"}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${color[dot]}`} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {unread > 0 && <span className="rounded-full bg-bad px-1.5 text-[10px] font-bold leading-4 text-white">{unread}</span>}
      <span className="num w-6 text-right text-xs text-muted">{count}</span>
    </button>
  );
}

function Row({ n, active, onOpen }: { n: Note; active: boolean; onOpen: () => void }) {
  const L = LEVEL[n.level];
  return (
    <li>
      <button type="button" onClick={onOpen} className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${active ? "bg-tint/70" : "hover:bg-subtle/70"}`}>
        {n.face_photo ? <img src={evid(n.face_photo)} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover ring-1 ring-line" />
          : <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-subtle text-muted ring-1 ring-line"><Icon name={L.icon} size={18} /></span>}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge tone={L.tone}>{L.label}</Badge><span className="text-xs font-semibold text-muted">{n.category_title}</span>
            {n.status === "new" && <span className="h-2 w-2 rounded-full bg-bad" aria-label="unread" />}
          </span>
          <span className={`mt-0.5 block truncate text-sm ${n.status === "new" ? "font-bold" : "font-medium"}`}>{n.title}</span>
          <span className="block truncate text-xs text-muted">{n.counter_name ?? "–"} · {when(n.at)}{n.clips.length ? ` · ${n.clips.length} clip${n.clips.length > 1 ? "s" : ""}` : ""}
            {n.level === "system" && n.resolved_at ? " · resolved" : ""}</span>
        </span>
        {n.review ? <Badge tone={VERDICT[n.review.verdict].tone} icon="check">{VERDICT[n.review.verdict].label}</Badge>
          : (n.level === "alarm" || n.level === "warning") && <Badge tone="warn">To review</Badge>}
      </button>
    </li>
  );
}

function Detail({ n, onClose, onChanged }: { n: Note; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [verdictNote, setVerdictNote] = useState(n.review?.note ?? "");
  const [showMarks, setShowMarks] = useState(true);
  const [busy, setBusy] = useState("");
  useEffect(() => { setVerdictNote(n.review?.note ?? ""); }, [n.id, n.review?.note]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const L = LEVEL[n.level];
  const review = async (verdict: string) => {
    setBusy(verdict);
    const r = await send("POST", `/api/notifications/${n.id}/review`, { verdict, note: verdictNote });
    setBusy("");
    if (!r.ok) { toast("error", String(r.data.error)); return; }
    toast("success", "Review saved", VERDICT[verdict].label); onChanged();
  };
  const keep = async (v: boolean) => { await send("POST", `/api/notifications/${n.id}/keep`, { keep: v }); onChanged(); };
  const del = async () => {
    if (!window.confirm("Delete this system notice?")) return;
    const r = await send("DELETE", `/api/notifications/${n.id}`);
    if (!r.ok) { toast("error", String(r.data.error)); return; }
    onClose(); onChanged();
  };
  const clip = (role: "overhead" | "face") => n.clips.find((c) => c.role === role);
  const kept = n.clips.some((c) => c.keep);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label={n.title} onClick={onClose}>
      <div className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-panel shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-subtle"><Icon name={L.icon} size={18} /></span>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-1.5"><Badge tone={L.tone}>{L.label}</Badge><span className="text-xs font-semibold text-muted">{n.category_title}</span></p>
            <h2 className="mt-1 text-base font-bold">{n.title}</h2>
            <p className="text-xs text-muted">{n.counter_name ?? "–"} · {when(n.at)}{n.person_track != null ? ` · person #${n.person_track}` : ""}</p>
          </div>
          <Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label="Close" />
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {n.detail && <p className="text-sm">{n.detail}</p>}
          {n.level === "system" && n.resolved_at && <Alert tone="good">Resolved {when(n.resolved_at)}.</Alert>}

          {(n.clips.length > 0 || n.face_photo || n.frame_photo) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {(["overhead", "face"] as const).map((role) => {
                const c = clip(role);
                return c ? (
                  <figure key={role} className="space-y-1">
                    <video src={evid(c.file)} controls preload="metadata" className="aspect-video w-full rounded-lg bg-black" />
                    <figcaption className="text-xs text-muted">{role === "overhead" ? "Overhead camera (what happened)" : "Face camera (who)"} · {Math.round(c.seconds)} s</figcaption>
                  </figure>) : null;
              })}
              {n.face_photo && <figure className="space-y-1"><img src={evid(n.face_photo)} alt="Customer face" className="aspect-square w-full max-w-[240px] rounded-lg object-cover ring-1 ring-line" />
                <figcaption className="text-xs text-muted">Best face photo</figcaption></figure>}
              {n.frame_photo && <figure className="space-y-1">
                <MarkedPhoto src={evid(n.frame_photo)} marks={showMarks ? n.marks : []} alt="The moment" />
                <figcaption className="flex items-center gap-2 text-xs text-muted"><span className="flex-1">The moment{n.marks.length ? " · red: where to look" : ""}</span>
                  {n.marks.length > 0 && <label className="flex items-center gap-1.5"><Switch checked={showMarks} label="Show marks" onChange={setShowMarks} />Show marks</label>}
                </figcaption></figure>}
            </div>)}

          {n.timeline.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">What happened</p>
              <ol className="space-y-1.5 border-l-2 border-line pl-4">{n.timeline.map((t, i) => (
                <li key={i} className="relative text-sm"><span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-accent ring-2 ring-panel" />
                  <span className="num mr-2 text-xs text-muted">{new Date(t.ts * 1000).toLocaleTimeString("en-IN")}</span>{t.text}</li>))}</ol>
            </div>)}

          {(n.level === "alarm" || n.level === "warning" || n.level === "manual") && (
            <div className="space-y-3 rounded-xl p-4 ring-1 ring-line">
              <p className="text-sm font-semibold">Your review</p>
              <p className="text-xs text-muted">Was it a real theft? Your answer is kept with the evidence and teaches the system which alarms are false.</p>
              <textarea className="field min-h-16 w-full text-sm" value={verdictNote} maxLength={1000} placeholder="Note (optional): what you saw, bill number, action taken…"
                onChange={(e) => setVerdictNote(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {(["real", "false", "unsure"] as const).map((v) => (
                  <Button key={v} size="sm" variant={n.review?.verdict === v ? "primary" : "outline"} loading={busy === v} onClick={() => review(v)}
                    icon={v === "real" ? "alert" : v === "false" ? "check" : "info"}>{VERDICT[v].label}</Button>))}
              </div>
              {n.review && <p className="text-xs text-muted">Reviewed {when(n.review.at)}: <b>{VERDICT[n.review.verdict].label}</b></p>}
              {n.clips.length > 0 && <label className="flex items-start gap-3 border-t border-line pt-3 text-sm">
                <Switch checked={kept} label="Keep as evidence" onChange={keep} />
                <span><span className="font-medium">Keep as evidence</span><span className="block text-xs text-muted">Kept clips are never deleted by the clip retention setting.</span></span>
              </label>}
            </div>)}
          {n.level === "system" && <Button size="sm" variant="ghost" icon="trash" onClick={del}>Delete notice</Button>}
        </div>
      </div>
    </div>
  );
}

/** From / To dates, each with the calendar of the date field (one day: the same date twice). */
function DateRange({ from, to, min, max, onChange }: { from: string; to: string; min?: string; max: string; onChange: (from: string, to: string) => void }) {
  const { theme } = usePrefs();
  const field = "field !py-1.5 text-sm";
  const style = { colorScheme: theme } as React.CSSProperties;          // calendar popup in the app's light / dark theme
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line bg-subtle px-2.5 py-1">
      <Icon name="calendar" size={15} className="text-muted" />
      <label className="flex items-center gap-1.5 text-xs font-medium text-muted">From
        <input type="date" className={field} style={style} value={from} min={min} max={to} required
          onChange={(e) => e.target.value && onChange(e.target.value, to)} /></label>
      <label className="flex items-center gap-1.5 text-xs font-medium text-muted">To
        <input type="date" className={field} style={style} value={to} min={from} max={max} required
          onChange={(e) => e.target.value && onChange(from, e.target.value)} /></label>
    </div>
  );
}

/** The moment photo with red marks drawn over it (the photo itself is never changed): a ring around the suspect's
 *  hands, a thin box around the person, a box around a piece. Marks are fractions of the photo. */
function MarkedPhoto({ src, marks, alt }: { src: string; marks: Mark[]; alt: string }) {
  return (
    <div className="relative">
      <img src={src} alt={alt} className="block w-full rounded-lg ring-1 ring-line" />
      {marks.length > 0 && (
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-label="Red marks: where to look">
          {marks.map((m, i) => {
            const [x1, y1, x2, y2] = m.box;
            return m.kind === "hands"
              ? <g key={i}>
                  <ellipse cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={(x2 - x1) / 2} ry={(y2 - y1) / 2} fill="none" stroke="#000" strokeOpacity={0.35} strokeWidth={6} vectorEffect="non-scaling-stroke" />
                  <ellipse cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={(x2 - x1) / 2} ry={(y2 - y1) / 2} fill="#ef2b2b" fillOpacity={0.08} stroke="#ef2b2b" strokeWidth={3.5} vectorEffect="non-scaling-stroke">
                    <animate attributeName="stroke-opacity" values="1;0.45;1" dur="1.6s" repeatCount="indefinite" />
                  </ellipse>
                </g>
              : <rect key={i} x={x1} y={y1} width={x2 - x1} height={y2 - y1} fill="none" stroke="#ef2b2b" strokeWidth={m.kind === "piece" ? 2.5 : 1.5}
                  strokeDasharray={m.kind === "person" ? "6 4" : undefined} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>)}
    </div>
  );
}
