// Live pictures.
//   LiveImg  an MJPEG stream / still that tries again by itself when the camera AI is still starting (one camera, e.g. a viewer)
//   PollImg  a fresh picture a few times a second over short requests. Use this when many cameras are on screen: each
//            MJPEG stream keeps one connection open, and the window allows only 6 to the same address, so the 7th
//            camera (or any other picture) would wait forever.
import { useEffect, useRef, useState } from "react";

export default function LiveImg({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [n, setN] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setN(0); setFailed(false); }, [src]);
  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => { setFailed(false); setN((x) => x + 1); }, 3000);
    return () => clearTimeout(t);
  }, [failed]);
  if (failed) return <div className={`${className ?? ""} grid place-items-center text-xs text-white/60`}>…</div>;
  return <img key={n} src={n ? `${src}${src.includes("?") ? "&" : "?"}r=${n}` : src} alt={alt} className={className} onError={() => setFailed(true)} />;
}

/** src: a still picture URL (e.g. /ai/<camera>/view.jpg); reloaded `fps` times a second, swapped only once loaded (no flicker). */
export function PollImg({ src, alt, className, fps = 4 }: { src: string; alt: string; className?: string; fps?: number }) {
  const [shown, setShown] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    let live = true, n = 0;
    const next = () => {
      if (!live || busy.current) return;
      busy.current = true;
      const url = `${src}${src.includes("?") ? "&" : "?"}t=${Date.now()}-${n++}`;
      const im = new Image();
      im.onload = () => { busy.current = false; if (live) setShown(url); };
      im.onerror = () => { busy.current = false; };
      im.src = url;
    };
    next();
    const i = setInterval(next, 1000 / fps);
    return () => { live = false; clearInterval(i); };
  }, [src, fps]);
  return shown ? <img src={shown} alt={alt} className={className} />
    : <div className={`${className ?? ""} grid place-items-center text-xs text-white/60`}>…</div>;
}
