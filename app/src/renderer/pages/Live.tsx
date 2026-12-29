// Live: every counter with all its cameras (overhead = what happens, face = who, corner / middle = where they go), and
// the whole shop: every person the cameras see, with one shop-wide number (G1, G2...) across all cameras, staff or
// customer, and where they are. Green = staff, orange = customer.
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button, { ButtonLink } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Icon from "@/components/ui/Icon";
import { PollImg } from "@/components/LiveImg";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { usePrefs } from "@/lib/prefs";
import { api, media, send } from "@/lib/data";
import { dur } from "@/lib/format";
import { type CamLive, type CounterInfo, type TrayRow, ROLE_LABEL, counterStatus } from "@/pages/Counters";

type Site = { running: boolean; cameras_wanted: number; live: null | { uptime_s: number; memory_mb: number; appearance: boolean;
  workers: { device: string; where: string; ms: number }[]; capacity: { demand_fps: number; done_fps: number };
  people: { gid: number; role: "staff" | "customer"; reason: string; name: string | null; camera_names: string[]; counter_names: string[]; floor: number[] | null; seconds: number }[];
  cameras: Record<string, CamLive & { name: string; role: string; floor: boolean }> } };

export default function LivePage() {
  const { t } = usePrefs();
  const [list, setList] = useState<CounterInfo[] | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api<{ counters: CounterInfo[] }>("/api/counters"), api<Site>("/api/site")]);
    if (a) setList(a.counters);
    if (b) setSite(b);
  }, []);
  useEffect(() => { load(); const i = setInterval(load, 2000); return () => clearInterval(i); }, [load]);
  const on = (list ?? []).filter((k) => k.enabled);
  const people = site?.live?.people ?? [];
  const inCounters = new Set(on.flatMap((k) => k.cameras.map((c) => c.id)));
  const others = Object.entries(site?.live?.cameras ?? {}).filter(([id]) => !inCounters.has(id));
  const cap = site?.live?.capacity;
  return (
    <div className="space-y-6">
      <PageHeader title={t("jgLive")} icon="activity" eyebrow={t("jgLiveEyebrow")} description={t("jgLiveDesc")}
        meta={<><MetaChip><Icon name="camera" size={13} />{Object.keys(site?.live?.cameras ?? {}).length} cameras analysed</MetaChip>
          <MetaChip><Icon name="userCheck" size={13} />{people.filter((p) => p.role === "staff").length} {t("jgStaffNow")}</MetaChip>
          <MetaChip><Icon name="users" size={13} />{people.filter((p) => p.role === "customer").length} {t("jgCustomersNow")}</MetaChip>
          {cap && <MetaChip><Icon name="gauge" size={13} />AI {cap.done_fps}/{cap.demand_fps} pictures/s</MetaChip>}</>} />
      {!list ? <Skeleton className="h-80" />
        : !on.length && !others.length ? <div className="card"><EmptyState icon="layers" title={t("jgNoCountersOn")} description={t("jgNoCountersOnSub")}
          action={<ButtonLink href="#/counters" icon="plus" size="sm">{t("jgCounters")}</ButtonLink>} /></div>
        : <>
          {on.map((k) => <CounterLive key={k.id} k={k} />)}
          <ShopLive site={site} others={others} />
        </>}
    </div>
  );
}

function CamTile({ id, name, role, live, running }: { id: string; name: string; role: string; live: CamLive | null | undefined; running: boolean }) {
  const { t } = usePrefs();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Icon name={role === "overhead" ? "scan" : "camera"} size={15} />{name}
        <span className="font-normal text-muted">· {ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? role}</span>
        {live && <span className="ml-auto text-xs font-normal text-muted">AI {live.ai_fps}/{live.target_fps}/s{live.idle ? " · idle" : ""}</span>}
      </div>
      <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
        {running && live ? <PollImg src={media(`/ai/${id}/view.jpg`)} alt={name} className="absolute inset-0 h-full w-full object-contain" />
          : <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-white/60">{live?.error ?? t("aiStarting")}</div>}
      </div>
      {live?.error && <p className="text-xs text-bad">{live.error}</p>}
      <div className="flex flex-wrap gap-1.5">
        {!live?.people.length ? <span className="text-xs text-muted">{t("lvNobody")}</span> : live.people.map((p) => (
          <Badge key={p.track} tone={p.role === "staff" ? "good" : "warn"} title={`${t("jgBy")}: ${t(`jgReason_${p.reason}` as any)}`}>
            G{p.gid} {p.role === "staff" ? t("jgStaff") : t("jgCustomer")}{p.name ? ` · ${p.name}` : ""}</Badge>))}
        {live?.pieces?.map((p) => <Badge key={`p${p.id}`} icon="scan" title={`Score ${p.conf}. The zero-shot detector also makes mistakes.`}>
          {p.kind} · {PLACE[p.place] ?? p.place}{p.holder != null ? ` · G${p.holder}` : ""}</Badge>)}
      </div>
    </div>
  );
}

const PLACE: Record<string, string> = { hand: "in hand", worn: "worn", tray: "on the tray", case: "in the case", billing: "at billing", counter: "on the counter" };
const TRAY: Record<TrayRow["status"], { text: string; tone: "good" | "warn" | "bad" | undefined; hint: string }> = {
  open: { text: "On the counter", tone: undefined, hint: "The tray is out now." },
  returned: { text: "Same count", tone: "good", hint: "It left the counter with as many pieces as it came with." },
  short: { text: "Fewer pieces", tone: "bad", hint: "Clearly fewer pieces were counted at the end. Check the two photos." },
  unsure: { text: "Check", tone: "warn", hint: "The difference is within the counter's own error, or the tray was handled after the last count." } };
const clock = (ts: number) => new Date(ts * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

/** The tray on the counter now, and the last ones. Counts are approximate until the trained detector (M5). */
function Trays({ k }: { k: CounterInfo }) {
  const over = k.cameras.find((c) => c.role === "overhead"), live = k.live;
  if (!live?.jewellery) return null;
  if (!over || !over.zones.tray_area)
    return <p className="border-t border-line px-5 py-3 text-sm text-muted">No tray counting yet: <a className="font-medium text-accent underline" href={over ? `#/counters/${k.id}/${over.id}` : "#/counters"}>draw the tray area</a> on the overhead camera.</p>;
  if (live.jewellery.counter_error) return <p className="border-t border-line px-5 py-3 text-sm text-bad">Tray counting is off: {live.jewellery.counter_error}</p>;
  const now = live.trays[0], rows = k.trays.filter((r) => r.status !== "open");
  const text = now?.tray ? `About ${now.tray.count_now} pieces on the tray (about ${now.tray.count_out} when it came out at ${clock(now.tray.out_at)})` : "No tray on the counter";
  return (
    <div className="space-y-3 border-t border-line px-5 py-4">
      <div className="flex flex-wrap items-center gap-2 text-sm"><Icon name="layers" size={15} /><span className="font-semibold">{text}</span>
        {now?.state === "counting" && <Badge dot pulse>Counting…</Badge>}{now?.state === "moving" && <Badge>Waiting until it is still</Badge>}
        <span className="ml-auto text-xs text-muted">Approximate: one missing piece may not show</span></div>
      {rows.length > 0 && <ul className="divide-y divide-line rounded-xl ring-1 ring-line">{rows.slice(0, 5).map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
          <span className="num text-muted">{clock(r.out_at)}{r.back_at ? ` – ${clock(r.back_at)}` : ""}</span>
          <span>about {r.count_out ?? "?"} out, {r.count_back ?? "?"} at the end</span>
          <Badge tone={TRAY[r.status].tone} title={TRAY[r.status].hint}>{TRAY[r.status].text}</Badge>
          <span className="ml-auto flex gap-1.5">{[r.out_photo, r.back_photo].map((p, i) => p && <img key={p} src={media(`/events/${p}`)} alt={i ? "Tray at the last count" : "Tray when it came out"}
            title={i ? "At the last count" : "When it came out"} className="h-10 w-16 rounded object-cover ring-1 ring-line" />)}</span>
        </li>))}</ul>}
    </div>
  );
}

function CounterLive({ k }: { k: CounterInfo }) {
  const { t } = usePrefs();
  const st = counterStatus(k, t), toast = useToast();
  const [saving, setSaving] = useState(false);
  const saveClip = async () => {
    setSaving(true);
    const r = await send("POST", `/api/counters/${k.id}/clip`, {});
    setSaving(false);
    if (r.ok) toast("success", "Saving the clip", `It appears under Notifications in about ${Math.round(r.data.ready_in_s) + 10} seconds.`);
    else toast("error", "The clip was not saved", String(r.data.error));
  };
  return (
    <Card className="overflow-hidden">
      <CardHeader title={k.name} icon="layers" description={k.live ? `${k.live.staff_now} staff · ${k.live.customers_now} customers at the counter` : undefined}
        actions={<>{k.live && <Button size="sm" icon="camera" loading={saving} onClick={saveClip}>Save clip</Button>}<Badge tone={st.tone} dot pulse={st.tone === "good"}>{st.text}</Badge>
          {k.live?.staff_faces ? <Badge icon="userCheck">{t("jgStaffFaces").replace("{n}", String(k.live.staff_faces.enrolled))}</Badge> : null}
          {!k.cameras.some((c) => Object.keys(c.zones).length) && <ButtonLink href="#/counters" size="sm" variant="outline" icon="edit">{t("jgDrawZonesNow")}</ButtonLink>}</>} />
      <div className={`grid gap-4 px-5 pb-5 ${k.cameras.length > 1 ? "xl:grid-cols-2" : ""} ${k.cameras.length > 2 ? "2xl:grid-cols-3" : ""}`}>
        {k.cameras.map((c) => <CamTile key={c.id} id={c.id} name={c.name} role={c.role} live={c.live} running={k.running} />)}
      </div>
      <Trays k={k} />
    </Card>
  );
}

function ShopLive({ site, others }: { site: Site | null; others: [string, CamLive & { name: string; role: string }][] }) {
  const live = site?.live;
  if (!live) return null;
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Whole shop" icon="users" description={`One number per person across all cameras${live.appearance ? " (floor position + appearance)" : " (floor position)"} · ${dur(live.uptime_s)} running · ${live.memory_mb} MB`}
        actions={<>{live.workers.map((w) => <Badge key={w.device}>{w.where} · {w.ms} ms</Badge>)}</>} />
      {others.length > 0 && <div className="grid gap-4 px-5 pb-4 xl:grid-cols-2 2xl:grid-cols-3">
        {others.map(([id, c]) => <CamTile key={id} id={id} name={c.name} role={c.role} live={c} running={!!site?.running} />)}</div>}
      {!live.people.length ? <EmptyState compact icon="users" title="Nobody in view" description="" />
        : <div className="overflow-x-auto border-t border-line"><table className="w-full text-sm">
          <thead className="bg-tint/70 text-left text-[0.72rem] font-semibold uppercase tracking-wider text-muted"><tr>
            <th className="px-5 py-2.5">Person</th><th className="px-3 py-2.5">Staff / customer</th><th className="px-3 py-2.5">Seen by</th>
            <th className="px-3 py-2.5">At counter</th><th className="px-3 py-2.5">Floor (m)</th><th className="px-5 py-2.5">In view</th></tr></thead>
          <tbody className="divide-y divide-line">{live.people.map((p) => (
            <tr key={p.gid}>
              <td className="px-5 py-2 font-semibold">G{p.gid}{p.name ? ` · ${p.name}` : ""}</td>
              <td className="px-3 py-2"><Badge tone={p.role === "staff" ? "good" : "warn"}>{p.role === "staff" ? "Staff" : "Customer"}</Badge></td>
              <td className="px-3 py-2 text-muted">{p.camera_names.join(", ")}</td>
              <td className="px-3 py-2 text-muted">{p.counter_names.join(", ") || "–"}</td>
              <td className="px-3 py-2 text-muted">{p.floor ? `${p.floor[0]}, ${p.floor[1]}` : "–"}</td>
              <td className="px-5 py-2 text-muted">{dur(p.seconds)}</td>
            </tr>))}</tbody></table></div>}
    </Card>
  );
}
