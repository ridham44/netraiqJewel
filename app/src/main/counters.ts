// Counters and the site engine's settings.
//
// The site engine (engine/jewelguard.py) analyses ALL the shop's AI cameras in one process. Which cameras: every camera
// a counter uses (its overhead, face and "also seen by" cameras) plus any camera switched on for AI on the Cameras page
// (corners, middle, door). Each camera has a role (overhead | face | wide), an analysis rate, optional floor calibration
// (4 floor points -> metres, for following one person across cameras) and zones per counter it sees.
// Folder: slots/_site/  site.yaml (written here) + <camera id>.secret (camera passwords; the database keeps them
// encrypted with safeStorage).
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";
import { type Cam, cams } from "./cameras";
import { db, getSettings } from "./db";
import { SLOTS } from "./paths";

export type Pt = [number, number];
export type ZoneSet = Record<string, Pt[]>;
/** Zones of a counter, per camera id. (Older counters kept them per role: {overhead: {...}, face: {...}}; still read.) */
export type Zones = Record<string, ZoneSet>;
export type Role = "overhead" | "face" | "wide";
export type Floor = { image: Pt[]; world: Pt[] };
export type CamAi = { role?: Role; fps?: number; floor?: Floor | null };
export type CounterRow = { id: string; name: string; overhead_camera_id: string | null; face_camera_id: string | null;
  billing_camera_id: string | null; zones: string; enabled: number; sort: number; settings: string; created_at: string };
export type Counter = Omit<CounterRow, "zones" | "settings"> & { zones: Zones; settings: Record<string, any>;
  overhead: Cam | null; face: Cam | null; views: Cam[]; ready: boolean };

export const SITE_ID = "_site";
export const ZONE_NAMES = { overhead: ["staff", "customer", "tray_area", "billing", "case"], face: ["staff", "customer"],
  wide: ["staff", "customer", "billing"] } as const;
export const DEFAULT_FPS: Record<Role, number> = { overhead: 8, face: 4, wide: 3 };

export function counters(): Counter[] {
  const cs = new Map(cams().map((c) => [c.id, c]));
  return (db.prepare("select * from counters order by sort, created_at").all() as CounterRow[]).map((r) => {
    const overhead = r.overhead_camera_id ? cs.get(r.overhead_camera_id) ?? null : null;
    const face = r.face_camera_id ? cs.get(r.face_camera_id) ?? null : null;
    const settings = JSON.parse(r.settings || "{}");
    const views = (Array.isArray(settings.views) ? settings.views : []).map((id: string) => cs.get(id)).filter((c: Cam | undefined): c is Cam => !!c);
    return { ...r, zones: JSON.parse(r.zones || "{}"), settings, overhead, face, views, ready: !!(overhead && overhead.enabled && overhead.canAi) };
  });
}
export const counterById = (id: string) => counters().find((c) => c.id === id) ?? null;

/** A counter's cameras with the part each plays for it. */
export function counterCams(k: Counter): { cam: Cam; role: Role }[] {
  const out: { cam: Cam; role: Role }[] = [];
  if (k.overhead) out.push({ cam: k.overhead, role: "overhead" });
  if (k.face && k.face.id !== k.overhead?.id) out.push({ cam: k.face, role: "face" });
  for (const v of k.views) if (!out.some((x) => x.cam.id === v.id)) out.push({ cam: v, role: "wide" });
  return out;
}
/** The zones a counter has on one of its cameras. */
export function zonesOn(k: Counter, camId: string, role: Role): ZoneSet {
  return k.zones[camId] ?? (role !== "wide" ? (k.zones as Record<string, ZoneSet>)[role] : undefined) ?? {};
}
export const camAi = (c: Cam): CamAi => (c.settings.jg ?? {}) as CamAi;

/** The cameras the site engine analyses, with their role (Cameras page setting, else what counters use them for). */
export function aiCameras(): { cam: Cam; role: Role; fps: number; counters: Counter[] }[] {
  const ks = counters().filter((k) => k.enabled && k.ready);
  const all = cams().filter((c) => c.enabled && c.canAi);
  const out = [];
  for (const c of all) {
    const uses = ks.filter((k) => counterCams(k).some((x) => x.cam.id === c.id));
    if (!c.ai_on && !uses.length) continue;
    const used = uses.flatMap((k) => counterCams(k).filter((x) => x.cam.id === c.id).map((x) => x.role));
    const role: Role = camAi(c).role ?? (used.includes("overhead") ? "overhead" : used.includes("face") ? "face" : "wide");
    out.push({ cam: c, role, fps: Number(camAi(c).fps) || DEFAULT_FPS[role], counters: uses });
  }
  return out;
}

/** How the engine reads one camera. Overhead cameras use the MAIN (sharp) stream: jewellery is small (design 5). */
function cameraSource(c: Cam, role: Role): Record<string, unknown> {
  const s = c.src;
  if (s.webcam !== null && s.webcam !== "") return { source: "webcam", device: s.webcam, width: 1280, height: 720 };
  let url = s.rtsp_url ?? "";
  if (/^https?:/i.test(url)) return { source: "stream", stream_url: url, width: 1280, height: 720 };
  if (role === "overhead" && c.kind === "nvr") url = url.replace(/subtype=1\b/, "subtype=0").replace(/(\/Streaming\/Channels\/\d+)02$/, "$101");
  const big = role === "overhead" || c.kind !== "nvr";
  const out: Record<string, unknown> = { source: "rtsp", rtsp_url: url, width: big ? 1280 : 704, height: big ? 720 : 576, rotate: c.settings.rotate ?? 0 };
  if (s.snapshot_url) Object.assign(out, { snapshot_url: s.snapshot_url, snapshot_user: s.username ?? "" });
  return out;
}

export function siteConfig(): Record<string, any> {
  const list = aiCameras();
  const cameras: Record<string, unknown> = {};
  for (const { cam, role, fps, counters: ks } of list) {
    const zones: Record<string, ZoneSet> = {};
    for (const k of ks) {
      const r = counterCams(k).find((x) => x.cam.id === cam.id)!.role;
      const z = zonesOn(k, cam.id, r);
      if (Object.keys(z).length) zones[k.id] = z;
    }
    const floor = camAi(cam).floor;
    cameras[cam.id] = { name: cam.name, role, fps, ...cameraSource(cam, role), zones, ...(floor ? { floor } : {}) };
  }
  const ks = counters().filter((k) => k.enabled && k.ready), s = getSettings();
  const read = (c: Cam | null) => (c && cameras[c.id] ? c.id : null);                     // clips come from these two cameras
  return { site: { name: "Shop" }, cameras, clips: { before_s: s.clip_before_s, after_s: s.clip_after_s },
    counters: Object.fromEntries(ks.map((k) => [k.id, { name: k.name, overhead: read(k.overhead), face: read(k.face) }])) };
}
const secrets = () => Object.fromEntries(aiCameras().map(({ cam }) => [cam.id, cam.src.password ?? ""]));
export const siteHash = () => createHash("sha1").update(JSON.stringify([siteConfig(), secrets()])).digest("hex").slice(0, 12);

export function writeSite(): string {
  const dir = path.join(SLOTS, SITE_ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "site.yaml"), "# All AI cameras of the shop. Written by NetraIQ JewelGuard (Cameras / Counters pages): change them there.\n"
    + YAML.stringify(siteConfig()));
  fs.rmSync(path.join(dir, "counter.yaml"), { force: true });
  for (const [id, pw] of Object.entries(secrets())) fs.writeFileSync(path.join(dir, `${id}.secret`), pw);
  return dir;
}
