// Counters: each jewellery counter has an overhead camera (required), a face camera (optional) and zones drawn on the
// pictures. One engine process per counter reads its folder slots/<counter>/ (pattern of WorkPass's writeSlot):
//   counter.yaml        cameras, zones, settings (overrides engine/counter.yaml)
//   overhead.secret     camera passwords (plain file in the user's own %APPDATA%, as WorkPass's camera.secret);
//   face.secret         the database keeps them encrypted (safeStorage)
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";
import { type Cam, cams } from "./cameras";
import { db } from "./db";
import { SLOTS } from "./paths";

export type Pt = [number, number];
export type Zones = { overhead?: Record<string, Pt[]>; face?: Record<string, Pt[]> };
export type CounterRow = { id: string; name: string; overhead_camera_id: string | null; face_camera_id: string | null;
  billing_camera_id: string | null; zones: string; enabled: number; sort: number; settings: string; created_at: string };
export type Counter = Omit<CounterRow, "zones" | "settings"> & { zones: Zones; settings: Record<string, any>;
  overhead: Cam | null; face: Cam | null; ready: boolean };

export const ZONE_NAMES = { overhead: ["staff", "customer", "tray_area", "billing", "case"], face: ["staff", "customer"] } as const;

export function counters(): Counter[] {
  const cs = new Map(cams().map((c) => [c.id, c]));
  return (db.prepare("select * from counters order by sort, created_at").all() as CounterRow[]).map((r) => {
    const overhead = r.overhead_camera_id ? cs.get(r.overhead_camera_id) ?? null : null;
    const face = r.face_camera_id ? cs.get(r.face_camera_id) ?? null : null;
    return { ...r, zones: JSON.parse(r.zones || "{}"), settings: JSON.parse(r.settings || "{}"), overhead, face,
      ready: !!(overhead && overhead.enabled && overhead.canAi) };
  });
}
export const counterById = (id: string) => counters().find((c) => c.id === id) ?? null;

/** How the engine reads one camera. The overhead camera uses the MAIN stream: jewellery is small (design section 5). */
function cameraCfg(c: Cam, role: "overhead" | "face"): Record<string, unknown> {
  const s = c.src;
  if (s.webcam !== null && s.webcam !== "") return { source: "webcam", device: s.webcam, width: 1280, height: 720 };
  let url = s.rtsp_url ?? "";
  if (/^https?:/i.test(url)) return { source: "stream", stream_url: url, width: 1280, height: 720 };
  if (role === "overhead" && c.kind === "nvr") {
    url = url.replace(/subtype=1\b/, "subtype=0").replace(/(\/Streaming\/Channels\/\d+)02$/, "$101");
  }
  const big = role === "overhead" || c.kind !== "nvr";
  const out: Record<string, unknown> = { source: "rtsp", rtsp_url: url, width: big ? 1280 : 704, height: big ? 720 : 576, rotate: c.settings.rotate ?? 0 };
  if (s.snapshot_url) Object.assign(out, { snapshot_url: s.snapshot_url, snapshot_user: s.username ?? "" });
  return out;
}

export function engineConfig(k: Counter): Record<string, unknown> {
  const cfg: Record<string, any> = {
    counter: { id: k.id, name: k.name },
    cameras: { overhead: k.overhead ? cameraCfg(k.overhead, "overhead") : null, face: k.face && k.face.enabled && k.face.canAi ? cameraCfg(k.face, "face") : null },
    zones: { overhead: k.zones.overhead ?? {}, face: k.zones.face ?? {} },
  };
  for (const [sec, vals] of Object.entries((k.settings.engine as Record<string, unknown>) ?? {})) cfg[sec] = vals;   // per-counter tuning
  return cfg;
}
const secrets = (k: Counter) => ({ overhead: k.overhead?.src.password ?? "", face: k.face?.src.password ?? "" });
export const slotHash = (k: Counter) => createHash("sha1").update(JSON.stringify([engineConfig(k), secrets(k)])).digest("hex").slice(0, 12);

export function writeSlot(k: Counter): string {
  const dir = path.join(SLOTS, k.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "counter.yaml"), `# Counter "${k.name}". Written by NetraIQ JewelGuard from the Counters page: change it there.\n` + YAML.stringify(engineConfig(k)));
  for (const [role, pw] of Object.entries(secrets(k))) fs.writeFileSync(path.join(dir, `${role}.secret`), pw);
  return dir;
}
