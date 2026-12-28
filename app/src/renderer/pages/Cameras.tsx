// All cameras (adapted from NetraIQ WorkPass pages/Cameras.tsx): pictures and which counter uses each camera. The AI is
// switched on per counter (Counters page), not per camera. A camera a counter engine reads shows that engine's picture.
import { useCallback, useEffect, useRef, useState } from "react";
import { usePrefs } from "@/lib/prefs";
import { api, media } from "@/lib/data";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button, { ButtonLink, Spinner } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Icon from "@/components/ui/Icon";
import LiveImg from "@/components/LiveImg";
import Segmented from "@/components/ui/Segmented";

export type CamInfo = { id: string; name: string; hint: string; kind: string; can_ai: boolean; has_snap: boolean; snap_age: number | null;
  snap_err: string | null; can_live: boolean; used: { counter: string; name: string; role: "overhead" | "face" }[];
  engine: { counter: string; role: "overhead" | "face" } | null };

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

export default function CamerasPage() {
  const { t } = usePrefs();
  const [cams, setCams] = useState<CamInfo[] | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const poll = useCallback(async () => { const g = await api<{ cameras: CamInfo[] }>("/api/cameras"); if (g) setCams(g.cameras); }, []);
  useEffect(() => {
    poll();
    const p = setInterval(poll, 3000), s = setInterval(() => setTick((k) => k + 1), 5000);
    return () => { clearInterval(p); clearInterval(s); };
  }, [poll]);

  const list = cams ?? [];
  const openCam = list.find((c) => c.id === open);
  return (
    <div className="space-y-6">
      <PageHeader title={t("cameras")} icon="grid" eyebrow={`${list.length} ${t("camsEyebrow")}`} description={t("jgCamsDesc")}
        meta={<MetaChip><Icon name="spark" size={13} />{list.filter((c) => c.engine).length} {t("jgCamsInUse")}</MetaChip>} />
      {cams && !list.length && (
        <div className="card flex flex-wrap items-center gap-3 px-5 py-8 text-sm text-muted">
          <Icon name="camera" size={16} /><span className="flex-1">{t("noCamerasYet")}</span>
          <ButtonLink href="#/setup" size="sm" icon="plus">{t("setupCameras")}</ButtonLink>
        </div>)}
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {list.map((c) => {
          const src = c.engine ? media(`/ai/${c.engine.counter}/${c.engine.role}/frame.jpg?t=${tick}`) : c.has_snap ? media(`/snap/${c.id}.jpg?t=${tick}`) : null;
          return (
            <div key={c.id} className="card overflow-hidden">
              <button type="button" onClick={() => setOpen(c.id)} className="relative block aspect-video w-full overflow-hidden bg-black" aria-label={`${t("open")} ${c.name}`}>
                {src ? <Snap src={src} alt={c.name} /> : <div className="absolute inset-0 grid place-items-center px-4 text-center text-xs text-white/60">{c.snap_err ?? t("noPicture")}</div>}
                {c.engine && <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-brand-grad px-2.5 py-0.5 text-[11px] font-bold text-white shadow-brand"><Icon name="spark" size={11} />{t("aiLive")}</span>}
              </button>
              <div className="space-y-1.5 px-4 py-3">
                <p className="truncate text-sm font-bold">{c.name}</p>
                <p className="truncate text-xs text-muted">{c.hint}</p>
                <div className="flex flex-wrap gap-1">{c.used.length ? c.used.map((u) => (
                  <Badge key={u.counter + u.role} tone={u.role === "overhead" ? "accent" : undefined}>{u.name} · {t(u.role === "overhead" ? "jgOverhead" : "jgFaceCam")}</Badge>))
                  : <span className="text-xs text-faint">{t("jgNotUsed")}</span>}</div>
              </div>
            </div>);
        })}
      </div>
      {openCam && <Viewer cam={openCam} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Viewer({ cam, onClose }: { cam: CamInfo; onClose: () => void }) {
  const { t: tr } = usePrefs();
  type Mode = "ai" | "live" | "snap";
  const [picked, setMode] = useState<Mode | null>(null);
  const modes: Mode[] = [...(cam.engine ? ["ai" as const] : []), ...(cam.can_live && !cam.engine ? ["live" as const] : []), ...(cam.has_snap ? ["snap" as const] : [])];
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
  const src = mode === "ai" && cam.engine ? media(`/ai/${cam.engine.counter}/${cam.engine.role}/video`) : mode === "live" ? media(`/live/${cam.id}`)
    : cam.has_snap ? media(`/snap/${cam.id}.jpg?t=${t}`) : null;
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
