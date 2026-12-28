// Draw zones (polygons) on a camera picture: pick a zone, click to add corner points, drag a point to move it,
// right-click a point to remove it. Points are fractions (0..1) of the picture, as the engine reads them.
import { useEffect, useRef, useState } from "react";

export type Pt = [number, number];
export type ZoneSet = Record<string, Pt[]>;
export const ZONE_COLORS: Record<string, string> = {
  staff: "#3cc85a", customer: "#ff9600", tray_area: "#28c8e6", billing: "#dc5ac8", case: "#b4b4b4",
};

export default function ZoneEditor({ src, zones, active, onChange, labels }: {
  src: string | null; zones: ZoneSet; active: string; onChange: (z: ZoneSet) => void; labels: Record<string, string>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ zone: string; i: number } | null>(null);
  const [ratio, setRatio] = useState(16 / 9);
  const [hover, setHover] = useState<Pt | null>(null);
  useEffect(() => { drag.current = null; }, [active]);

  const at = (e: React.PointerEvent | React.MouseEvent): Pt => {
    const r = box.current!.getBoundingClientRect();
    const c = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1e4) / 1e4));
    return [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)];
  };
  const setPt = (zone: string, i: number, p: Pt | null) => {
    const pts = [...(zones[zone] ?? [])];
    if (p) pts[i] = p; else pts.splice(i, 1);
    const next = { ...zones, [zone]: pts };
    if (!pts.length) delete next[zone];
    onChange(next);
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || drag.current) return;
    onChange({ ...zones, [active]: [...(zones[active] ?? []), at(e)] });
  };
  const onMove = (e: React.PointerEvent) => {
    const p = at(e);
    setHover(p);
    if (drag.current) setPt(drag.current.zone, drag.current.i, p);
  };
  const names = Object.keys(zones);
  const cur = zones[active] ?? [];

  return (
    <div ref={box} className="relative w-full select-none overflow-hidden rounded-xl bg-black ring-1 ring-line" style={{ aspectRatio: String(ratio) }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null; }}
      onPointerLeave={() => { drag.current = null; setHover(null); }} onContextMenu={(e) => e.preventDefault()}>
      {src ? <img src={src} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-fill"
        onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) setRatio(i.naturalWidth / i.naturalHeight); }} />
        : <div className="absolute inset-0 grid place-items-center text-xs text-white/60">…</div>}
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full cursor-crosshair">
        {names.map((n) => {
          const pts = zones[n], c = ZONE_COLORS[n] ?? "#fff";
          const d = pts.map((p) => p.join(",")).join(" ");
          return pts.length >= 3
            ? <polygon key={n} points={d} fill={c} fillOpacity={n === active ? 0.28 : 0.15} stroke={c} strokeWidth={n === active ? 3 : 2} vectorEffect="non-scaling-stroke" />
            : <polyline key={n} points={d} fill="none" stroke={c} strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />;
        })}
        {hover && cur.length > 0 && !drag.current && (
          <polyline points={[cur[cur.length - 1], hover, ...(cur.length >= 2 ? [cur[0]] : [])].map((p) => p.join(",")).join(" ")}
            fill="none" stroke={ZONE_COLORS[active] ?? "#fff"} strokeWidth={1.5} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />)}
      </svg>
      {names.map((n) => {
        const pts = zones[n];
        const lx = Math.min(...pts.map((p) => p[0])), ly = Math.min(...pts.map((p) => p[1]));
        return (
          <span key={`l-${n}`} className="pointer-events-none absolute rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black"
            style={{ left: `${lx * 100}%`, top: `${ly * 100}%`, background: ZONE_COLORS[n] ?? "#fff", transform: "translate(4px, 4px)" }}>{labels[n] ?? n}</span>);
      })}
      {names.map((n) => zones[n].map((p, i) => (
        <span key={`${n}-${i}`} title={n === active ? "Drag to move, right-click to remove" : labels[n]}
          className={`absolute -ml-[7px] -mt-[7px] h-[14px] w-[14px] rounded-full border-2 border-black ${n === active ? "cursor-grab" : "pointer-events-none opacity-60"}`}
          style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%`, background: ZONE_COLORS[n] ?? "#fff" }}
          onPointerDown={(e) => {
            if (n !== active) return;
            e.stopPropagation();
            if (e.button === 2) { setPt(n, i, null); return; }
            drag.current = { zone: n, i };
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          }} />)))}
    </div>
  );
}
