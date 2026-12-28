// All cameras of the shop (adapted from NetraIQ WorkPass pages/Cameras.tsx). ALL AI cameras are analysed together by one
// site engine: every camera a counter uses, plus any camera switched on here (corners, middle, door) to follow people
// around the shop. Per camera: role, analysis rate, and floor calibration (4 floor points -> metres), which lets the
// system recognise one person seen by several cameras as the same person.
import { useCallback, useEffect, useRef, useState } from "react";
import { usePrefs } from "@/lib/prefs";
import { api, media, send } from "@/lib/data";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button, { ButtonLink, Spinner } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Icon from "@/components/ui/Icon";
import LiveImg from "@/components/LiveImg";
import Segmented from "@/components/ui/Segmented";
import Switch from "@/components/ui/Switch";
import { Alert } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";

type Role = "overhead" | "face" | "wide";
type Pt = [number, number];
export type CamInfo = { id: string; name: string; hint: string; kind: string; can_ai: boolean; ai_on: boolean; analysed: boolean;
  role: Role | null; role_set: Role | null; fps: number | null; floor: { image: Pt[]; world: Pt[] } | null; reading: boolean;
  has_snap: boolean; snap_age: number | null; snap_err: string | null; can_live: boolean;
  used: { counter: string; name: string; role: Role }[] };
const ROLE: Record<Role, string> = { overhead: "Overhead", face: "Face", wide: "Corner / middle" };

/** Snapshot that swaps only when the next picture has loaded (no flicker). */
function Snap({ src, alt }: { src: string | null; alt: string }) {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!src) return;
    const im = new Image();
    im.onload = () => setShown(src);
    im.src = src;
  }, [src]);
  return shown ? <img src={shown} alt={alt} className="absolute inset-0 h-full w-full object-cover" />
    : <div className="absolute inset-0 grid place-items-center text-white/60"><Spinner size={18} /></div>;
}
const picture = (c: CamInfo, tick: number) => c.reading ? media(`/ai/${c.id}/frame.jpg?t=${tick}`) : c.has_snap ? media(`/snap/${c.id}.jpg?t=${tick}`) : null;

export default function CamerasPage() {
  const { t } = usePrefs();
  const toast = useToast();
  const [cams, setCams] = useState<CamInfo[] | null>(null);
  const [fpsDefault, setFpsDefault] = useState<Record<Role, number>>({ overhead: 8, face: 4, wide: 3 });
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [floorFor, setFloorFor] = useState<string | null>(null);
  const poll = useCallback(async () => {
    const g = await api<{ cameras: CamInfo[]; default_fps: Record<Role, number> }>("/api/cameras");
    if (g) { setCams(g.cameras); setFpsDefault(g.default_fps); }
  }, []);
  useEffect(() => {
    poll();
    const p = setInterval(poll, 3000), s = setInterval(() => setTick((k) => k + 1), 5000);
    return () => { clearInterval(p); clearInterval(s); };
  }, [poll]);
  const setAi = async (c: CamInfo, body: Record<string, unknown>) => {
    const r = await send("PUT", `/api/cameras/${c.id}/ai`, body);
    if (!r.ok) toast("error", String(r.data.error ?? "Error")); else poll();
  };

  const list = cams ?? [];
  const analysed = list.filter((c) => c.analysed);
  const demand = analysed.reduce((a, c) => a + (c.fps ?? 0), 0);
  return (
    <div className="space-y-6">
      <PageHeader title={t("cameras")} icon="grid" eyebrow={`${list.length} ${t("camsEyebrow")}`}
        description="All the shop's cameras. The AI watches all of them at once: every camera a counter uses, plus corner and middle cameras you switch on here to follow people around the shop. Calibrate the floor of each camera so one person seen by several cameras is recognised as the same person."
        meta={<><MetaChip><Icon name="spark" size={13} />{analysed.length} analysed</MetaChip>
          <MetaChip><Icon name="gauge" size={13} />{demand} pictures/s asked</MetaChip>
          <MetaChip><Icon name="scan" size={13} />{analysed.filter((c) => c.floor).length}/{analysed.length} floor-calibrated</MetaChip></>} />
      {cams && !list.length && (
        <div className="card flex flex-wrap items-center gap-3 px-5 py-8 text-sm text-muted">
          <Icon name="camera" size={16} /><span className="flex-1">{t("noCamerasYet")}</span>
          <ButtonLink href="#/setup" size="sm" icon="plus">{t("setupCameras")}</ButtonLink>
        </div>)}
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {list.map((c) => {
          const src = picture(c, tick), forced = c.used.length > 0;
          return (
            <div key={c.id} className={`card overflow-hidden ${c.analysed ? "ring-2 ring-accent/50" : ""}`}>
              <button type="button" onClick={() => setOpen(c.id)} className="relative block aspect-video w-full overflow-hidden bg-black" aria-label={`${t("open")} ${c.name}`}>
                {src ? <Snap src={src} alt={c.name} /> : <div className="absolute inset-0 grid place-items-center px-4 text-center text-xs text-white/60">{c.snap_err ?? t("noPicture")}</div>}
                {c.reading && <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-brand-grad px-2.5 py-0.5 text-[11px] font-bold text-white shadow-brand"><Icon name="spark" size={11} />{t("aiLive")}</span>}
                {c.floor && <span className="absolute right-2.5 top-2.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white/90 backdrop-blur">floor calibrated</span>}
              </button>
              <div className="space-y-2 px-4 py-3">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{c.name}</p><p className="truncate text-xs text-muted">{c.hint}</p></div>
                  <span className="text-xs font-medium text-muted">AI</span>
                  <Switch checked={c.analysed} disabled={!c.can_ai || forced} label={`AI ${c.name}`} onChange={(v) => setAi(c, { ai_on: v })} />
                </div>
                {forced && <div className="flex flex-wrap gap-1">{c.used.map((u) => <Badge key={u.counter + u.role} tone={u.role === "overhead" ? "accent" : undefined}>{u.name} · {ROLE[u.role]}</Badge>)}</div>}
                {c.analysed && <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] font-medium text-muted">Role
                    <select className="field mt-0.5 w-full !py-1 text-xs" value={c.role_set ?? ""} onChange={(e) => setAi(c, { role: e.target.value || null })}>
                      <option value="">Automatic ({ROLE[c.role ?? "wide"]})</option>
                      {(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></label>
                  <label className="text-[11px] font-medium text-muted">Pictures/s
                    <input className="field mt-0.5 w-full !py-1 text-xs" type="number" min={1} max={15} defaultValue={c.fps ?? fpsDefault[c.role ?? "wide"]}
                      onBlur={(e) => Number(e.target.value) !== c.fps && setAi(c, { fps: e.target.value ? Number(e.target.value) : null })} /></label>
                </div>}
                {c.analysed && <Button size="sm" variant="outline" icon="scan" className="w-full" onClick={() => setFloorFor(c.id)}>{c.floor ? "Floor calibration (change)" : "Calibrate floor"}</Button>}
                {!c.analysed && !forced && c.can_ai && <p className="text-xs text-faint">Not analysed. Switch AI on for corner / middle cameras.</p>}
              </div>
            </div>);
        })}
      </div>
      {list.find((c) => c.id === open) && <Viewer cam={list.find((c) => c.id === open)!} onClose={() => setOpen(null)} />}
      {list.find((c) => c.id === floorFor) && <FloorDialog cam={list.find((c) => c.id === floorFor)!} onClose={() => setFloorFor(null)} onSaved={poll} />}
    </div>
  );
}

/** Floor calibration: 4 points on the floor in the picture (drag the numbered dots) and their places on the shop floor
 *  in metres (from one corner of the shop / counter: X along, Y across). Tiles or counter corners are good points. */
function FloorDialog({ cam, onClose, onSaved }: { cam: CamInfo; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [img, setImg] = useState<Pt[]>(cam.floor?.image ?? [[0.3, 0.6], [0.7, 0.6], [0.8, 0.9], [0.2, 0.9]]);
  const [world, setWorld] = useState<string[][]>((cam.floor?.world ?? [[0, 0], [2, 0], [2, 2], [0, 2]]).map((p) => p.map(String)));
  const [ratio, setRatio] = useState(16 / 9);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null), drag = useRef<number | null>(null);
  const [tick] = useState(Date.now());
  const src = cam.reading ? media(`/ai/${cam.id}/frame.jpg?t=${tick}`) : cam.has_snap ? media(`/snap/${cam.id}.jpg?t=${tick}`) : null;
  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !box.current) return;
    const r = box.current.getBoundingClientRect(), c = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1e4) / 1e4));
    const n = [...img]; n[drag.current] = [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)]; setImg(n);
  };
  const save = async (clear = false) => {
    setBusy(true);
    const r = await send("PUT", `/api/cameras/${cam.id}/floor`, { floor: clear ? null : { image: img, world: world.map((p) => p.map(Number)) } });
    setBusy(false);
    if (!r.ok) { toast("error", String(r.data.error ?? "Error")); return; }
    toast("success", clear ? "Floor calibration removed" : "Floor calibration saved", "The camera AI restarts with it."); onSaved(); onClose();
  };
  const colors = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6"];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Floor calibration" onClick={onClose}>
      <div className="card flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line px-5 py-3"><h2 className="flex-1 text-[15px] font-bold">Floor calibration: {cam.name}</h2>
          <Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label="Close" /></div>
        <div className="grid gap-5 overflow-y-auto p-5 lg:grid-cols-[1fr_300px]">
          <div ref={box} className="relative w-full select-none overflow-hidden rounded-xl bg-black" style={{ aspectRatio: String(ratio) }}
            onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
            {src ? <img src={src} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-fill"
              onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth) setRatio(i.naturalWidth / i.naturalHeight); }} />
              : <div className="absolute inset-0 grid place-items-center text-xs text-white/60">No picture yet</div>}
            <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
              <polygon points={img.map((p) => p.join(",")).join(" ")} fill="#38bdf8" fillOpacity={0.15} stroke="#38bdf8" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </svg>
            {img.map((p, i) => (
              <span key={i} onPointerDown={(e) => { drag.current = i; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); }}
                className="absolute -ml-3 -mt-3 grid h-6 w-6 cursor-grab place-items-center rounded-full border-2 border-black text-[11px] font-bold text-black"
                style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%`, background: colors[i] }}>{i + 1}</span>))}
          </div>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted">Drag the 4 numbered dots onto 4 points ON THE FLOOR that you can measure (floor tile corners, the corners of a counter's base, a mat). Then type where each point is on the shop floor in metres, measured from one corner of the shop. Use the same corner and directions for every camera.</p>
            {img.map((_, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-black" style={{ background: colors[i] }}>{i + 1}</span>
                <label className="flex items-center gap-1 text-xs text-muted">X<input className="field w-20 !py-1 text-sm" type="number" step="0.1" value={world[i][0]}
                  onChange={(e) => { const w = world.map((r) => [...r]); w[i][0] = e.target.value; setWorld(w); }} /></label>
                <label className="flex items-center gap-1 text-xs text-muted">Y<input className="field w-20 !py-1 text-sm" type="number" step="0.1" value={world[i][1]}
                  onChange={(e) => { const w = world.map((r) => [...r]); w[i][1] = e.target.value; setWorld(w); }} /></label>
                <span className="text-xs text-muted">m</span>
              </div>))}
            <Alert tone="info">Without calibration, people are matched between cameras by their look only, which can mix up staff in the same uniform.</Alert>
            <div className="flex flex-wrap gap-2">
              <Button icon="check" loading={busy} onClick={() => save()}>Save</Button>
              {cam.floor && <Button variant="ghost" icon="trash" onClick={() => save(true)}>Remove</Button>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Viewer({ cam, onClose }: { cam: CamInfo; onClose: () => void }) {
  const { t: tr } = usePrefs();
  type Mode = "ai" | "live" | "snap";
  const [picked, setMode] = useState<Mode | null>(null);
  const modes: Mode[] = [...(cam.reading ? ["ai" as const] : []), ...(cam.can_live && !cam.reading ? ["live" as const] : []), ...(cam.has_snap ? ["snap" as const] : [])];
  const mode: Mode = picked && modes.includes(picked) ? picked : modes[0] ?? "snap";
  const label: Record<Mode, string> = { ai: tr("aiView"), live: tr("liveView"), snap: tr("snapshot") };
  const [t, setT] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const i = setInterval(() => setT((x) => x + 1), 2000);
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => { clearInterval(i); window.removeEventListener("keydown", k); };
  }, [onClose]);
  const src = mode === "ai" ? media(`/ai/${cam.id}/video`) : mode === "live" ? media(`/live/${cam.id}`) : cam.has_snap ? media(`/snap/${cam.id}.jpg?t=${t}`) : null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={cam.name} onClick={onClose}>
      <div className="card w-full max-w-5xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="flex-1 text-[15px] font-bold">{cam.name} <span className="font-normal text-muted">· {cam.hint}</span></h2>
          {modes.length > 1 && <Segmented label={tr("view")} value={mode} onChange={setMode} options={modes.map((m) => ({ value: m, label: label[m] }))} />}
          <Button size="sm" variant="ghost" icon="maximize" onClick={() => box.current?.requestFullscreen?.().catch(() => {})}>{tr("fullScreen")}</Button>
          <Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label={tr("close")} />
        </div>
        <div ref={box} className="relative aspect-video w-full bg-black">
          {src ? <LiveImg key={src.split("?")[0]} src={src} alt={cam.name} className="absolute inset-0 h-full w-full object-contain" />
            : <div className="absolute inset-0 grid place-items-center text-sm text-white/60">{tr("noPictureAvail")}</div>}
        </div>
      </div>
    </div>
  );
}
