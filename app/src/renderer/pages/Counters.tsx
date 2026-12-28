// Counters: each jewellery counter = an overhead camera (required, directly above the counter) + a face camera (optional,
// the existing camera facing customers) + zones drawn on their pictures. Saving zones restarts that counter's engine.
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button, { ButtonLink } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Icon from "@/components/ui/Icon";
import Switch from "@/components/ui/Switch";
import Segmented from "@/components/ui/Segmented";
import { Card, CardHeader } from "@/components/ui/Card";
import { Alert, EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import ZoneEditor, { ZONE_COLORS, type ZoneSet } from "@/components/ZoneEditor";
import { usePrefs } from "@/lib/prefs";
import { api, media, send } from "@/lib/data";
import type { UiKey } from "@/lib/i18n";
import type { CamInfo } from "@/pages/Cameras";

type CamRef = { id: string; name: string; enabled: boolean; can_ai: boolean } | null;
export type CounterInfo = { id: string; name: string; enabled: boolean; ready: boolean; running: boolean;
  zones: { overhead?: ZoneSet; face?: ZoneSet }; overhead: CamRef; face: CamRef;
  live: null | { uptime_s: number; memory_mb: number; staff_now: number; customers_now: number;
    staff_faces: { enrolled: number; recogniser: string } | null;
    cameras: Record<string, { ok: boolean; error: string | null; camera_fps: number; ai_fps: number; device: string; size: [number, number] | null;
      people: { track: number; role: "staff" | "customer"; reason: string; name: string | null; box: number[]; seconds: number }[] }> } };
type Role = "overhead" | "face";
const ZONE_KEYS: Record<Role, string[]> = { overhead: ["staff", "customer", "tray_area", "billing", "case"], face: ["staff", "customer"] };

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block space-y-1.5 text-sm font-medium"><span>{label}</span>{children}{hint && <span className="block text-xs font-normal text-muted">{hint}</span>}</label>;
}

export function counterStatus(k: CounterInfo, t: (k: UiKey) => string): { tone: "good" | "warn" | "bad" | undefined; text: string } {
  if (!k.enabled) return { tone: undefined, text: t("jgOff") };
  if (!k.ready) return { tone: "bad", text: t("jgNeedsOverhead") };
  if (!k.running) return { tone: "warn", text: t("aiStarting") };
  const err = Object.values(k.live?.cameras ?? {}).find((c) => c.error)?.error;
  if (err) return { tone: "bad", text: err };
  if (!k.live) return { tone: "warn", text: t("aiStarting") };
  return { tone: "good", text: `${k.live.cameras.overhead?.ai_fps ?? 0} fps` };
}

export default function CountersPage() {
  const { t } = usePrefs();
  const toast = useToast();
  const [list, setList] = useState<CounterInfo[] | null>(null);
  const [cams, setCams] = useState<CamInfo[]>([]);
  const [dlg, setDlg] = useState<null | { id?: string; name: string; overhead: string; face: string }>(null);
  const [busy, setBusy] = useState("");
  const [zoneFor, setZoneFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api<{ counters: CounterInfo[] }>("/api/counters"), api<{ cameras: CamInfo[] }>("/api/cameras")]);
    if (a) setList(a.counters);
    if (b) setCams(b.cameras);
  }, []);
  useEffect(() => { load(); const i = setInterval(load, 3000); return () => clearInterval(i); }, [load]);

  const save = async () => {
    if (!dlg) return;
    setBusy("save");
    const body = { name: dlg.name, overhead_camera_id: dlg.overhead || undefined, face_camera_id: dlg.face || null };
    const r = dlg.id ? await send("PATCH", `/api/counters/${dlg.id}`, body) : await send("POST", "/api/counters", body);
    setBusy("");
    if (!r.ok) { toast("error", String(r.data.error ?? t("suSaveFailed"))); return; }
    toast("success", t("suSaved")); setDlg(null);
    if (!dlg.id && r.data.id) setZoneFor(r.data.id);
    load();
  };
  const patch = async (k: CounterInfo, body: Record<string, unknown>) => {
    const r = await send("PATCH", `/api/counters/${k.id}`, body);
    if (!r.ok) toast("error", String(r.data.error ?? t("suSaveFailed")));
    load();
  };
  const remove = async (k: CounterInfo) => {
    if (!window.confirm(t("jgDeleteCounterQ").replace("{name}", k.name))) return;
    const r = await send("DELETE", `/api/counters/${k.id}`);
    if (!r.ok) { toast("error", String(r.data.error)); return; }
    if (zoneFor === k.id) setZoneFor(null);
    load();
  };

  const usable = cams.filter((c) => c.can_ai);
  const zk = list?.find((k) => k.id === zoneFor) ?? null;
  return (
    <div className="space-y-6">
      <PageHeader title={t("jgCounters")} icon="layers" eyebrow={t("jgCountersEyebrow")} description={t("jgCountersDesc")}
        actions={<Button icon="plus" onClick={() => setDlg({ name: "", overhead: "", face: "" })} disabled={!cams.length}>{t("jgAddCounter")}</Button>} />

      {list && !cams.length && <Alert tone="warn" icon="camera">{t("jgNoCamerasFirst")} <ButtonLink href="#/setup" size="sm" variant="ghost">{t("setupCameras")}</ButtonLink></Alert>}

      <Card className="overflow-hidden">
        <CardHeader title={t("jgCounters")} icon="layers" count={list?.length || undefined} />
        {!list ? <div className="px-5 pb-5"><Skeleton className="h-16" /></div>
          : !list.length ? <EmptyState icon="layers" title={t("jgNoCounters")} description={t("jgNoCountersSub")} />
          : <ul className="divide-y divide-line border-t border-line">{list.map((k) => {
            const st = counterStatus(k, t);
            const nz = Object.keys(k.zones.overhead ?? {}).length;
            return (
              <li key={k.id} className={`flex flex-wrap items-center gap-3 px-5 py-3 ${zoneFor === k.id ? "bg-tint/60" : ""}`}>
                <div className="min-w-0 flex-[1_1_16rem]">
                  <p className="flex items-center gap-2 text-sm font-semibold">{k.name}<Badge tone={st.tone} dot>{st.text}</Badge></p>
                  <p className="truncate text-xs text-muted">{t("jgOverhead")}: {k.overhead?.name ?? "–"} · {t("jgFaceCam")}: {k.face?.name ?? t("jgNone")}
                    {" · "}{nz ? t("jgZonesN").replace("{n}", String(nz)) : <b className="text-warn">{t("jgNoZones")}</b>}</p>
                </div>
                {k.live && <span className="text-xs text-muted"><Icon name="userCheck" size={12} className="inline" /> {k.live.staff_now} · <Icon name="users" size={12} className="inline" /> {k.live.customers_now}</span>}
                <Button size="sm" variant={zoneFor === k.id ? "primary" : "outline"} icon="edit" onClick={() => setZoneFor(zoneFor === k.id ? null : k.id)}>{t("jgZones")}</Button>
                <Button size="sm" variant="ghost" icon="settings" onClick={() => setDlg({ id: k.id, name: k.name, overhead: k.overhead?.id ?? "", face: k.face?.id ?? "" })}>{t("suEdit")}</Button>
                <Switch checked={k.enabled} label={`${t("suOn")} ${k.name}`} onChange={(v) => patch(k, { enabled: v })} />
                <Button size="sm" variant="ghost" icon="trash" aria-label={t("suRemove")} onClick={() => remove(k)} />
              </li>);
          })}</ul>}
      </Card>

      {zk && <ZonePanel key={zk.id} k={zk} cams={cams} onSaved={load} />}

      {dlg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" onClick={() => setDlg(null)}>
          <div className="card w-full max-w-lg overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 border-b border-line px-5 py-3.5"><h2 className="flex-1 text-[15px] font-bold">{dlg.id ? t("jgEditCounter") : t("jgAddCounter")}</h2>
              <Button size="sm" variant="ghost" icon="x" onClick={() => setDlg(null)} aria-label={t("close")} /></div>
            <div className="space-y-4 px-5 py-4">
              <Field label={t("suName")}><input className="field w-full" value={dlg.name} maxLength={80} placeholder={t("jgCounterNamePh")} onChange={(e) => setDlg({ ...dlg, name: e.target.value })} /></Field>
              <Field label={t("jgOverhead")} hint={t("jgOverheadHint")}>
                <select className="field w-full" value={dlg.overhead} onChange={(e) => setDlg({ ...dlg, overhead: e.target.value })}>
                  <option value="">{t("jgChoose")}</option>
                  {usable.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.hint}</option>)}</select></Field>
              <Field label={t("jgFaceCam")} hint={t("jgFaceHint")}>
                <select className="field w-full" value={dlg.face} onChange={(e) => setDlg({ ...dlg, face: e.target.value })}>
                  <option value="">{t("jgNone")}</option>
                  {usable.filter((c) => c.id !== dlg.overhead).map((c) => <option key={c.id} value={c.id}>{c.name} · {c.hint}</option>)}</select></Field>
            </div>
            <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
              <Button variant="ghost" onClick={() => setDlg(null)}>{t("cancel")}</Button>
              <Button icon="check" loading={busy === "save"} onClick={save}>{t("suSave")}</Button></div>
          </div>
        </div>)}
    </div>
  );
}

function ZonePanel({ k, cams, onSaved }: { k: CounterInfo; cams: CamInfo[]; onSaved: () => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [role, setRole] = useState<Role>("overhead");
  const [zones, setZones] = useState<Record<Role, ZoneSet>>({ overhead: k.zones.overhead ?? {}, face: k.zones.face ?? {} });
  const [active, setActive] = useState("staff");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => { const i = setInterval(() => setTick((x) => x + 1), 4000); return () => clearInterval(i); }, []);
  useEffect(() => { setActive(ZONE_KEYS[role][0]); }, [role]);

  const cam = role === "overhead" ? k.overhead : k.face;
  const camInfo = cams.find((c) => c.id === cam?.id);
  // the picture to draw on: the engine's plain picture while it runs, else the camera's snapshot
  const src = !cam ? null : k.running && k.live?.cameras?.[role] ? media(`/ai/${k.id}/${role}/frame.jpg?t=${tick}`)
    : camInfo?.has_snap ? media(`/snap/${cam.id}.jpg?t=${tick}`) : null;
  const labels = Object.fromEntries(ZONE_KEYS[role].map((z) => [z, t(`jgZone_${z}` as UiKey)]));

  const save = async () => {
    setBusy(true);
    const r = await send("PUT", `/api/counters/${k.id}/zones`, { role, zones: zones[role] });
    setBusy(false);
    if (!r.ok) { toast("error", String(r.data.error ?? t("suSaveFailed"))); return; }
    toast("success", t("jgZonesSaved")); setDirty(false); onSaved();
  };
  const change = (z: ZoneSet) => { setZones({ ...zones, [role]: z }); setDirty(true); };
  const clear = () => { const z = { ...zones[role] }; delete z[active]; change(z); };
  const undo = () => { const pts = zones[role][active]; if (pts?.length) { const z = { ...zones[role], [active]: pts.slice(0, -1) }; if (!z[active].length) delete z[active]; change(z); } };
  const missing = role === "overhead" ? ["staff", "customer"].filter((z) => (zones.overhead[z]?.length ?? 0) < 3) : [];

  return (
    <Card>
      <CardHeader title={`${t("jgZones")}: ${k.name}`} icon="edit" description={t("jgZonesHelp")}
        actions={<Segmented label={t("view")} value={role} onChange={(v) => setRole(v as Role)}
          options={[{ value: "overhead", label: t("jgOverhead") }, ...(k.face ? [{ value: "face", label: t("jgFaceCam") }] : [])]} />} />
      <div className="grid gap-5 px-5 pb-5 xl:grid-cols-[1fr_280px]">
        {cam ? <ZoneEditor src={src} zones={zones[role]} active={active} onChange={change} labels={labels} />
          : <EmptyState icon="camera" title={t("jgNoCamera")} description="" />}
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t("jgDrawZone")}</p>
          <div className="space-y-1.5">{ZONE_KEYS[role].map((z) => {
            const n = zones[role][z]?.length ?? 0;
            return (
              <button key={z} type="button" onClick={() => setActive(z)} aria-pressed={active === z}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm ring-1 ${active === z ? "bg-tint font-semibold ring-accent" : "ring-line hover:bg-subtle"}`}>
                <span className="h-3.5 w-3.5 shrink-0 rounded-sm" style={{ background: ZONE_COLORS[z] }} />
                <span className="flex-1">{labels[z]}<span className="block text-[11px] font-normal text-muted">{t(`jgZone_${z}Hint` as UiKey)}</span></span>
                <span className="text-xs text-muted">{n >= 3 ? <Icon name="check" size={14} /> : n ? `${n}/3` : ""}</span>
              </button>);
          })}</div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" icon="refresh" onClick={undo}>{t("jgUndoPoint")}</Button>
            <Button size="sm" variant="outline" icon="trash" onClick={clear}>{t("jgClearZone")}</Button>
          </div>
          {missing.length > 0 && <Alert tone="warn" icon="info">{t("jgZonesNeeded")}</Alert>}
          <Button className="w-full" icon="check" loading={busy} disabled={!dirty} onClick={save}>{t("jgSaveZones")}</Button>
          <p className="text-xs text-muted">{t("jgZonesRestart")}</p>
        </div>
      </div>
    </Card>
  );
}
