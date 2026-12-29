// The window's API over Electron IPC (no HTTP). Adapted from NetraIQ WorkPass desktop/src/main/api.ts (netraiqv3 workpass-pi
// 8368f6e): PIN lock, staff enrolment, recorders / cameras setup, health, backup kept; counters (zones) added.
import { BrowserWindow, dialog } from "electron";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type Cam, type Hub, cams, decrypt, encrypt, hubChannelSource, hubs } from "./cameras";
import { type Counter, type Pt, type Role, type Zones, DEFAULT_FPS, ZONE_NAMES, aiCameras, camAi, counterById, counterCams, counters, zonesOn } from "./counters";
import { categoryCounts, listNotifications, unreadSummary, recentTrays } from "./events";
import { DEFAULTS, closeDb, db, getSettings, openDb, setSetting } from "./db";
import { DigestClient } from "./digest";
import { engines, grabFrame, grabPicture, enginePost } from "./engine";
import { DATA, DB_FILE, PHOTOS, STAFF_DIR } from "./paths";
import { health } from "./health";

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const fail = (msg: string, status = 400): never => { throw new ApiError(status, msg); };
type Ctx = { params: Record<string, string>; body: any; query: URLSearchParams };
type Handler = (c: Ctx) => unknown | Promise<unknown>;
const routes: { method: string; re: RegExp; keys: string[]; fn: Handler }[] = [];
function route(spec: string, fn: Handler) {
  const [method, p] = spec.split(" ");
  const keys: string[] = [];
  const re = new RegExp("^" + p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([\\w.-]+)"; }) + "$");
  routes.push({ method, re, keys, fn });
}

// ------------------------------------------------------------------ PIN lock (optional, set in Setup)
export let locked = false;
export const lockAtStart = () => { locked = !!getSettings().pin_hash; };
const hashPin = (pin: string, salt = randomBytes(16).toString("hex")) => `${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
function pinOk(pin: string): boolean {
  const h = getSettings().pin_hash;
  if (!h) return true;
  const [salt, want] = h.split(":");
  const got = scryptSync(String(pin), salt, 32);
  return timingSafeEqual(got, Buffer.from(want, "hex"));
}
let pinFails = 0, pinWait = 0;
const OPEN = new Set(["GET /api/lock", "POST /api/unlock", "GET /api/app"]);

export async function handle(method: string, url: string, body: unknown): Promise<{ status: number; data: unknown }> {
  const u = new URL(url, "app://x");
  const key = `${method} ${u.pathname}`;
  if (locked && !OPEN.has(key)) return { status: 423, data: { error: "locked" } };
  for (const r of routes) {
    const m = r.method === method ? r.re.exec(u.pathname) : null;
    if (!m) continue;
    try {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
      const data = await r.fn({ params, body: body ?? {}, query: u.searchParams });
      return { status: 200, data: data ?? { ok: true } };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, data: { error: e.message } };
      return { status: 500, data: { error: String((e as Error)?.message ?? e).slice(0, 300) } };
    }
  }
  return { status: 404, data: { error: "not found" } };
}

route("GET /api/lock", () => ({ locked, has_pin: !!getSettings().pin_hash }));
route("POST /api/unlock", ({ body }) => {
  if (Date.now() < pinWait) fail("Too many wrong tries. Wait a minute.", 429);
  if (!pinOk(String(body.pin ?? ""))) { if (++pinFails >= 5) { pinWait = Date.now() + 60_000; pinFails = 0; } fail("Wrong PIN", 403); }
  pinFails = 0; locked = false;
  return { ok: true };
});
route("POST /api/lock", () => { if (getSettings().pin_hash) locked = true; return { locked }; });

// ------------------------------------------------------------------ helpers
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const int = (v: unknown, lo: number, hi: number, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) fail(`${what} must be a whole number from ${lo} to ${hi}.`);
  return n;
};
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const newId = (p: string) => `${p}-${randomBytes(5).toString("hex")}`;
function camOrFail(id: string): Cam { return cams().find((c) => c.id === id) ?? fail("Camera not found", 404); }

// ------------------------------------------------------------------ cameras: pictures, AI, role, rate, floor calibration
function camView(c: Cam, ks: Counter[], analysed: Map<string, { role: Role; fps: number }>) {
  const sn = engines.snaps.get(c.id), ai = camAi(c), a = analysed.get(c.id);
  const used = ks.flatMap((k) => counterCams(k).filter((x) => x.cam.id === c.id).map((x) => ({ counter: k.id, name: k.name, role: x.role })));
  return { id: c.id, name: c.name, hint: c.hint ?? (c.kind === "nvr" ? `Channel ${c.channel}` : c.kind === "ip" ? "IP camera" : "Webcam"),
    kind: c.kind, can_ai: c.canAi, ai_on: !!c.ai_on, analysed: !!a, role: a?.role ?? ai.role ?? null, role_set: ai.role ?? null,
    fps: a?.fps ?? ai.fps ?? null, floor: ai.floor ?? null, reading: engines.reads(c.id),
    has_snap: !!sn?.jpg, snap_age: sn?.t ? Math.round((Date.now() - sn.t) / 1000) : null, snap_err: sn?.err ?? null,
    can_live: !!(c.src.rtsp_url || c.src.webcam !== null), used };
}
route("GET /api/cameras", () => {
  const ks = counters(), analysed = new Map(aiCameras().map((x) => [x.cam.id, { role: x.role, fps: x.fps }]));
  return { cameras: cams().filter((c) => c.enabled).map((c) => camView(c, ks, analysed)), default_fps: DEFAULT_FPS };
});
function setCamAi(id: string, patch: Record<string, unknown>) {
  const row = db.prepare("select settings from cameras where id = ?").get(id) as { settings: string } | undefined ?? fail("Camera not found", 404);
  const s = JSON.parse(row.settings || "{}");
  s.jg = { ...(s.jg ?? {}), ...patch };
  for (const k of Object.keys(s.jg)) if (s.jg[k] === null || s.jg[k] === undefined) delete s.jg[k];
  db.prepare("update cameras set settings = ? where id = ?").run(JSON.stringify(s), id);
}
/** AI for one camera: {ai_on, role: overhead|face|wide|null (= automatic), fps: 1..15|null (= by role)}. */
route("PUT /api/cameras/:id/ai", async ({ params, body: b }) => {
  const c = camOrFail(params.id);
  if (b.ai_on !== undefined) {
    if (b.ai_on && !c.canAi) fail("This camera has no video stream (RTSP) for the AI.");
    db.prepare("update cameras set ai_on = ? where id = ?").run(b.ai_on ? 1 : 0, c.id);
  }
  const patch: Record<string, unknown> = {};
  if (b.role !== undefined) patch.role = b.role === null || b.role === "" ? null : ["overhead", "face", "wide"].includes(b.role) ? b.role : fail("role: overhead, face or wide");
  if (b.fps !== undefined) patch.fps = b.fps === null || b.fps === "" ? null : int(b.fps, 1, 15, "Pictures a second");
  if (Object.keys(patch).length) setCamAi(c.id, patch);
  await engines.apply();
  return { ok: true };
});
/** Floor calibration: 4 points in the picture (fractions) and where they are on the shop floor (metres), or null. */
route("PUT /api/cameras/:id/floor", async ({ params, body: b }) => {
  const c = camOrFail(params.id);
  if (b.floor === null) { setCamAi(c.id, { floor: null }); await engines.apply(); return { ok: true }; }
  const pts = (v: unknown, lo: number, hi: number, what: string): Pt[] => {
    if (!Array.isArray(v) || v.length !== 4) fail(`${what}: exactly 4 points.`);
    return (v as unknown[]).map((p) => {
      const a = Array.isArray(p) ? p.map(Number) : [];
      if (a.length !== 2 || a.some((x) => !Number.isFinite(x) || x < lo || x > hi)) fail(`${what}: a point is out of range.`);
      return [Math.round(a[0] * 1e4) / 1e4, Math.round(a[1] * 1e4) / 1e4] as Pt;
    });
  };
  const image = pts(b.floor?.image, 0, 1, "Picture points"), world = pts(b.floor?.world, -1000, 1000, "Floor positions (metres)");
  const area = Math.abs(world.reduce((s, p, i) => s + p[0] * world[(i + 1) % 4][1] - world[(i + 1) % 4][0] * p[1], 0)) / 2;
  if (area < 0.25) fail("The 4 floor positions must enclose an area (at least 0.5 m x 0.5 m); check the metres.");
  setCamAi(c.id, { floor: { image, world } });
  await engines.apply();
  return { ok: true };
});

// ------------------------------------------------------------------ the whole shop now (site engine)
route("GET /api/site", async () => {
  const d = await engines.state();
  const ks = counters(), name = new Map(cams().map((c) => [c.id, c.name]));
  return {
    running: engines.running, cameras_wanted: aiCameras().length,
    live: d && { uptime_s: d.uptime_s, memory_mb: d.memory_mb, staff_faces: d.staff_faces, appearance: d.appearance, workers: d.workers, capacity: d.capacity,
      people: (d.people ?? []).map((p: any) => ({ ...p, camera_names: (p.cameras ?? []).map((c: string) => name.get(c) ?? c),
        counter_names: (p.counters ?? []).map((c: string) => ks.find((k) => k.id === c)?.name ?? c) })),
      cameras: Object.fromEntries(Object.entries(d.cameras ?? {}).map(([id, c]: [string, any]) => [id, { name: c.name, role: c.role, ok: c.ok, error: c.error,
        camera_fps: c.camera_fps, ai_fps: c.ai_fps, target_fps: c.target_fps, idle: c.idle, floor: c.floor, people: c.people }])) },
  };
});

// ------------------------------------------------------------------ counters
function counterView(k: Counter, d: any) {
  const live = (id: string) => d?.cameras?.[id];
  return {
    id: k.id, name: k.name, enabled: !!k.enabled, ready: k.ready, running: engines.running && !!d?.counters?.[k.id], zones: k.zones,
    overhead: k.overhead && { id: k.overhead.id, name: k.overhead.name }, face: k.face && { id: k.face.id, name: k.face.name },
    views: k.views.map((v) => ({ id: v.id, name: v.name })),
    cameras: counterCams(k).map(({ cam, role }) => ({ id: cam.id, name: cam.name, role, zones: zonesOn(k, cam.id, role),
      live: live(cam.id) && { ok: live(cam.id).ok, error: live(cam.id).error, camera_fps: live(cam.id).camera_fps, ai_fps: live(cam.id).ai_fps,
        target_fps: live(cam.id).target_fps, idle: live(cam.id).idle, people: live(cam.id).people, pieces: live(cam.id).pieces ?? [] } })),
    trays: recentTrays(k.id),
    live: d && d.counters?.[k.id] ? { uptime_s: d.uptime_s, memory_mb: d.memory_mb, staff_faces: d.staff_faces,
      staff_now: d.counters[k.id].staff_now, customers_now: d.counters[k.id].customers_now,
      trays: d.counters[k.id].trays ?? [], jewellery: d.jewellery ?? null } : null,
  };
}
route("GET /api/counters", async () => {
  const d = await engines.state();
  return { counters: counters().map((k) => counterView(k, k.enabled ? d : null)), zone_names: ZONE_NAMES };
});
route("GET /api/counters/:id", async ({ params }) => {
  const k = counterById(params.id) ?? fail("Counter not found", 404);
  return counterView(k, k.enabled ? await engines.state() : null);
});

/** "Save clip": the last seconds (Setup: seconds before / after) of the counter's overhead and face camera. */
route("POST /api/counters/:id/clip", async ({ params }) => {
  const k = counterById(params.id) ?? fail("Counter not found", 404);
  const port = engines.port;
  if (!k.enabled || !port) fail("The camera AI is not running, so there is no recording to save.", 409);
  try { return { ok: true, ...(await enginePost(port as number, "/api/clip", { counter: k.id })) }; }
  catch (e) { return fail(`The clip could not be saved (${(e as Error).message}). Is the camera AI still starting?`, 503); }
});

function counterCamsBody(b: any, selfId: string | null) {
  const out: Record<string, string | null> = {};
  if (b.overhead_camera_id !== undefined) {
    const c = camOrFail(String(b.overhead_camera_id));
    if (!c.canAi) fail("The overhead camera needs a video stream (RTSP) or must be a webcam.");
    const used = counters().find((k) => k.id !== selfId && k.overhead?.id === c.id);
    if (used) fail(`That camera is already the overhead camera of "${used.name}".`);
    out.overhead_camera_id = c.id;
  }
  if (b.face_camera_id !== undefined) out.face_camera_id = b.face_camera_id ? camOrFail(String(b.face_camera_id)).id : null;   // may be shared
  if (out.face_camera_id && out.face_camera_id === (out.overhead_camera_id ?? counterById(selfId ?? "")?.overhead?.id))
    fail("The face camera must be a different camera from the overhead camera.");
  return out;
}
/** "Also seen by": other cameras (corners, middle) that see this counter, as camera ids. */
function viewsBody(b: any, settings: Record<string, any>) {
  if (b.views === undefined) return settings;
  const ids: string[] = (Array.isArray(b.views) ? b.views : []).map(String).slice(0, 12);
  for (const id of ids) if (!camOrFail(id).canAi) fail("A camera that sees the counter has no video stream (RTSP).");
  return { ...settings, views: [...new Set(ids)] };
}
route("POST /api/counters", async ({ body: b }) => {
  const name = str(b.name, 80) || fail("Name is required.");
  if (!b.overhead_camera_id) fail("Choose the overhead camera (the one above the counter).");
  const cs = counterCamsBody(b, null), id = newId("ctr");
  const n = db.prepare("select coalesce(max(sort), 0) + 1 n from counters").get() as { n: number };
  db.prepare("insert into counters (id, name, overhead_camera_id, face_camera_id, sort, settings) values (?, ?, ?, ?, ?, ?)")
    .run(id, name, cs.overhead_camera_id, cs.face_camera_id ?? null, n.n, JSON.stringify(viewsBody(b, {})));
  await engines.apply();
  return { ok: true, id };
});
route("PATCH /api/counters/:id", async ({ params, body: b }) => {
  const k = counterById(params.id) ?? fail("Counter not found", 404);
  const set: Record<string, unknown> = { ...counterCamsBody(b, params.id) };
  if (b.name !== undefined) set.name = str(b.name, 80) || fail("Name is required.");
  if (b.enabled !== undefined) set.enabled = b.enabled ? 1 : 0;
  if (b.views !== undefined) set.settings = JSON.stringify(viewsBody(b, k.settings));
  const cols = Object.keys(set);
  if (cols.length) db.prepare(`update counters set ${cols.map((c) => `${c} = ?`).join(", ")} where id = ?`).run(...cols.map((x) => set[x]), params.id);
  await engines.apply();
  return { ok: true };
});
route("DELETE /api/counters/:id", async ({ params }) => {
  if (!db.prepare("delete from counters where id = ?").run(params.id).changes) fail("Counter not found", 404);
  await engines.apply();
  return { ok: true };
});
/** Zones of a counter on one of its cameras: {camera: <camera id>, zones: {staff: [[x, y], ...], ...}} (0..1 of the picture). */
route("PUT /api/counters/:id/zones", async ({ params, body: b }) => {
  const k = counterById(params.id) ?? fail("Counter not found", 404);
  const cc = counterCams(k).find((x) => x.cam.id === String(b.camera)) ?? fail("That camera is not one of this counter's cameras.");
  const allowed: readonly string[] = ZONE_NAMES[cc.role];
  const zones: Record<string, Pt[]> = {};
  for (const [name, poly] of Object.entries((b.zones ?? {}) as Record<string, unknown>)) {
    if (!allowed.includes(name)) fail(`Zone "${name}" is not used on a ${cc.role} camera.`);
    if (!Array.isArray(poly) || poly.length < 3 || poly.length > 40) fail(`Zone "${name}" needs 3 to 40 points.`);
    zones[name] = (poly as unknown[]).map((p: unknown) => {
      const a = Array.isArray(p) ? p.map(Number) : [];
      if (a.length !== 2 || a.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) fail(`A point of zone "${name}" is outside the picture.`);
      return [Math.round(a[0] * 1e4) / 1e4, Math.round(a[1] * 1e4) / 1e4] as Pt;
    });
  }
  const all: Zones = { ...k.zones, [cc.cam.id]: zones };
  if (cc.role !== "wide") delete (all as Record<string, unknown>)[cc.role];       // old per-role entry replaced
  db.prepare("update counters set zones = ? where id = ?").run(JSON.stringify(all), k.id);
  await engines.apply();                                   // the engine restarts with the new zones
  return { ok: true, zones: all };
});

// ------------------------------------------------------------------ notifications (alarms, warnings, clips, system notices)
/** from / to: YYYY-MM-DD (this PC's dates, both days included); default the last 30 days up to today. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function dateRange(q: URLSearchParams) {
  const today = new Date().toLocaleDateString("en-CA");
  const back = new Date(Date.now() - 29 * 86_400_000).toLocaleDateString("en-CA");
  let from = DATE.test(q.get("from") ?? "") ? q.get("from")! : back, to = DATE.test(q.get("to") ?? "") ? q.get("to")! : today;
  if (from > to) [from, to] = [to, from];
  const start = new Date(`${from}T00:00:00`).getTime() / 1000, end = new Date(`${to}T00:00:00`).getTime() / 1000 + 86400;
  return { from, to, start, end };
}
route("GET /api/notifications", ({ query: q }) => {
  const r = dateRange(q);
  return {
    items: listNotifications({ category: q.get("category"), level: q.get("level"), status: q.get("status"), counter: q.get("counter"), from: r.start, to: r.end }),
    categories: categoryCounts(r.start, r.end), summary: unreadSummary(), from: r.from, to: r.to,
    first_day: (db.prepare("select min(at) a from events").get() as { a: string | null }).a?.slice(0, 10) ?? null,
    counters: counters().map((k) => ({ id: k.id, name: k.name })),
  };
});
route("GET /api/notifications/summary", () => ({ ...unreadSummary(), sound: getSettings().alert_sound }));
/** Mark as seen: {ids: [...]} or {all: true} (optionally only one category). */
route("POST /api/notifications/seen", ({ body: b }) => {
  const at = new Date().toLocaleString("sv-SE");
  if (b.all === true) {
    const cat = b.category ? str(b.category, 60) : null;
    db.prepare(`update events set status = 'seen', seen_at = ? where status = 'new'${cat ? " and rule = ?" : ""}`).run(...(cat ? [at, cat] : [at]));
  } else {
    const ids: string[] = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 500) : [];
    const up = db.prepare("update events set status = 'seen', seen_at = ? where id = ? and status = 'new'");
    db.transaction(() => { for (const id of ids) up.run(at, id); })();
  }
  return { ok: true, summary: unreadSummary() };
});
/** The manager's verdict on an alarm / warning: real, false or unsure (+ note). Also training data. */
route("POST /api/notifications/:id/review", ({ params, body: b }) => {
  const verdict = ["real", "false", "unsure"].includes(String(b.verdict)) ? String(b.verdict) : fail("verdict: real, false or unsure");
  const e = db.prepare("select level from events where id = ?").get(params.id) as { level: string } | undefined ?? fail("Notification not found", 404);
  if (e.level === "system") fail("System notices are not reviewed.");
  db.transaction(() => {
    db.prepare(`insert into reviews (event_id, verdict, note) values (?, ?, ?) on conflict(event_id) do update set verdict = excluded.verdict,
      note = excluded.note, at = datetime('now')`).run(params.id, verdict, str(b.note, 1000) || null);
    db.prepare("update events set status = 'reviewed', seen_at = coalesce(seen_at, ?) where id = ?").run(new Date().toLocaleString("sv-SE"), params.id);
  })();
  return { ok: true };
});
/** Keep the clips as evidence (never deleted by the retention setting), or let them go again. */
route("POST /api/notifications/:id/keep", ({ params, body: b }) => {
  db.prepare("update clips set keep = ? where event_id = ?").run(b.keep ? 1 : 0, params.id);
  return { ok: true };
});
/** System notices can be deleted; alarms and warnings stay (evidence) until the retention period ends. */
route("DELETE /api/notifications/:id", ({ params }) => {
  const e = db.prepare("select level from events where id = ?").get(params.id) as { level: string } | undefined ?? fail("Notification not found", 404);
  if (e.level !== "system") fail("Only system notices can be deleted. Mark an alarm as a false alarm instead.");
  db.prepare("delete from events where id = ?").run(params.id);
  return { ok: true };
});

// ------------------------------------------------------------------ staff (face enrolment)
const MAX_PHOTOS = 40;
type StaffRow = { id: string; name: string; role: string | null; created_at: string };
function staffList() {
  const ph = db.prepare("select staff_id, file, camera_face from staff_photos order by id").all() as { staff_id: string; file: string; camera_face: string | null }[];
  return (db.prepare("select * from staff order by name collate nocase").all() as StaffRow[]).map((s) => ({
    id: s.id, name: s.name, role: s.role ?? undefined, added: s.created_at.replace(" ", "T") + "Z",
    photos: ph.filter((p) => p.staff_id === s.id).map((p) => p.file),
    camera_faces: [] as string[] }));
}
/** staff/index.json for the engines' staff check (engine/jg/staffdb.py reads it, reloads when it changes). */
export function writeStaffIndex() {
  const idx = staffList().filter((s) => s.photos.length).map((s) => ({ id: s.id, name: s.name, photos: s.photos }));
  fs.writeFileSync(path.join(STAFF_DIR, "index.json.tmp"), JSON.stringify(idx));
  fs.renameSync(path.join(STAFF_DIR, "index.json.tmp"), path.join(STAFF_DIR, "index.json"));
}
function jpeg(p: unknown): Buffer {
  const m = typeof p === "string" ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(p) : null;
  if (!m) fail("Photos must be JPEG");
  const buf = Buffer.from(m![1], "base64");
  if (buf.length > 3_000_000 || buf[0] !== 0xff || buf[1] !== 0xd8) fail("A photo is too big or not a JPEG");
  return buf;
}
// (WorkPass could also add face photos its cameras took; JewelGuard keeps no camera face database: privacy, design 12)
function addPhotos(staffId: string, bufs: Buffer[]) {
  const have = (db.prepare("select file from staff_photos where staff_id = ?").all(staffId) as { file: string }[]).map((x) => x.file);
  if (have.length + bufs.length > MAX_PHOTOS) fail(`At most ${MAX_PHOTOS} photos per person: remove some first.`, 409);
  let n = Math.max(-1, ...have.map((p) => Number(/-(\d+)\.jpg$/.exec(p)?.[1] ?? -1))) + 1;
  const ins = db.prepare("insert into staff_photos (staff_id, file, camera_face) values (?, ?, ?)");
  for (const b of bufs) { const f = `${staffId}-${n++}.jpg`; fs.writeFileSync(path.join(STAFF_DIR, f), b); ins.run(staffId, f, null); }
}
function newPerson(b: any) {
  const name = str(b.name, 80), role = str(b.role, 80);
  if (!name) fail("Name is required");
  if (b.consent !== true) fail("The person's consent is required before enrolling their face");
  const id = randomBytes(6).toString("hex");
  db.prepare("insert into staff (id, name, role) values (?, ?, ?)").run(id, name, role || null);
  return id;
}

route("GET /api/staff", () => ({ staff: staffList() }));
route("POST /api/staff", ({ body: b }) => {
  const photos: unknown[] = Array.isArray(b.photos) ? b.photos : [];
  if (photos.length < 1) fail("Add at least one face photo");
  const bufs = photos.map(jpeg);
  let id = "";
  db.transaction(() => { id = newPerson(b); addPhotos(id, bufs); })();
  writeStaffIndex();
  return { ok: true, staff: staffList().find((s) => s.id === id) };
});
route("PATCH /api/staff/:id", ({ params, body: b }) => {
  const name = str(b.name, 80);
  if (!name) fail("Name is required");
  if (!db.prepare("update staff set name = ?, role = ? where id = ?").run(name, str(b.role, 80) || null, params.id).changes) fail("not found", 404);
  writeStaffIndex();
  return { ok: true };
});
route("DELETE /api/staff/:id", ({ params }) => {
  const files = db.prepare("select file from staff_photos where staff_id = ?").all(params.id) as { file: string }[];
  if (!db.prepare("delete from staff where id = ?").run(params.id).changes) fail("not found", 404);
  for (const f of files) fs.rmSync(path.join(STAFF_DIR, f.file), { force: true });
  writeStaffIndex();
  return { ok: true };
});
route("POST /api/staff/:id/photos", ({ params, body }) => {
  if (!db.prepare("select 1 from staff where id = ?").get(params.id)) fail("not found", 404);
  addPhotos(params.id, (Array.isArray(body.photos) ? body.photos : [body.photo]).map(jpeg));
  writeStaffIndex();
  return { ok: true, staff: staffList().find((s) => s.id === params.id) };
});
route("DELETE /api/staff/:id/photos/:file", ({ params }) => {
  const n = db.prepare("select count(*) n from staff_photos where staff_id = ?").get(params.id) as { n: number };
  if (n.n <= 1) fail("A person needs at least one photo. Delete the person instead.");
  if (!db.prepare("delete from staff_photos where staff_id = ? and file = ?").run(params.id, params.file).changes) fail("not found", 404);
  fs.rmSync(path.join(STAFF_DIR, params.file), { force: true });
  writeStaffIndex();
  return { ok: true };
});
// ------------------------------------------------------------------ setup: hubs (NVR / DVR), cameras, settings
route("GET /api/manage", () => {
  const busy = engines.busyCams();
  return {
    hubs: hubs().map(({ password_enc, ...h }) => ({ ...h, https: !!h.https, has_password: !!password_enc })),
    cameras: (db.prepare("select * from cameras order by sort, created_at").all() as any[]).map(({ secret_enc, source, settings, ...c }) => ({
      ...c, enabled: !!c.enabled, ai_on: !!c.ai_on, has_password: !!secret_enc, source: JSON.parse(source || "{}"),
      settings: JSON.parse(settings || "{}"), running: busy.has(c.id) })),
    settings: { ...getSettings(), pin_hash: undefined, has_pin: !!getSettings().pin_hash },
    defaults: { max_counters: DEFAULTS.max_counters }, cpus: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30),
    data_dir: DATA,
  };
});

function hubFields(b: any, creating: boolean) {
  const f: Record<string, unknown> = {};
  const has = (k: string) => creating || b[k] !== undefined;
  if (has("name")) { f.name = str(b.name, 80); if (!f.name) fail("Name is required."); }
  if (has("brand")) f.brand = ["dahua", "hikvision", "generic"].includes(String(b.brand)) ? b.brand : "dahua";
  if (has("host")) { f.host = str(b.host, 253); if (!HOST.test(f.host as string)) fail("Address: an IP address, e.g. 192.168.0.200"); }
  if (has("https")) f.https = b.https === true || b.https === "true" ? 1 : 0;
  if (has("http_port")) f.http_port = b.http_port === undefined || b.http_port === "" ? (f.https ? 443 : 80) : int(b.http_port, 1, 65535, "Web port");
  if (has("rtsp_port")) f.rtsp_port = b.rtsp_port === undefined || b.rtsp_port === "" ? 554 : int(b.rtsp_port, 1, 65535, "RTSP port");
  if (has("username")) f.username = str(b.username, 60) || "admin";
  if (has("channels")) f.channels = int(b.channels ?? 8, 1, 128, "Channels");
  if (b.rtsp_template !== undefined) f.rtsp_template = str(b.rtsp_template, 500) || null;
  if (b.snapshot_template !== undefined) f.snapshot_template = str(b.snapshot_template, 500) || null;
  if (b.password !== undefined) f.password_enc = encrypt(String(b.password ?? "").slice(0, 200));
  return f;
}
function syncChannels(hubId: string, names: Record<number, string> = {}) {
  const h = db.prepare("select * from hubs where id = ?").get(hubId) as Hub;
  const have = new Set((db.prepare("select channel from cameras where hub_id = ?").all(hubId) as { channel: number }[]).map((r) => r.channel));
  const ins = db.prepare("insert into cameras (id, name, kind, hub_id, channel, sort, enabled) values (?, ?, 'nvr', ?, ?, ?, 1)");
  for (let ch = 1; ch <= h.channels; ch++) if (!have.has(ch)) ins.run(newId("cam"), names[ch] || `${h.name} ch ${ch}`, hubId, ch, ch);
  db.prepare("delete from cameras where hub_id = ? and channel > ?").run(hubId, h.channels);
}
route("POST /api/manage/hubs", async ({ body: b }) => {
  const f = hubFields(b, true), id = newId("hub");
  if (f.brand === "generic" && !f.rtsp_template && !f.snapshot_template) fail("Generic recorders need an RTSP or snapshot address pattern with {channel}.");
  const cols = Object.keys(f);
  db.prepare(`insert into hubs (id, ${cols.join(", ")}) values (?, ${cols.map(() => "?").join(", ")})`).run(id, ...cols.map((k) => f[k]));
  const names: Record<number, string> = {};
  for (const x of (Array.isArray(b.found) ? b.found : []) as { channel: number; name: string }[]) names[Number(x.channel)] = str(x.name, 80);
  syncChannels(id, names);
  await engines.apply();
  return { ok: true, id };
});
route("PATCH /api/manage/hubs/:id", async ({ params, body: b }) => {
  const f = hubFields(b, false), cols = Object.keys(f);
  if (cols.length && !db.prepare(`update hubs set ${cols.map((c) => `${c} = ?`).join(", ")} where id = ?`).run(...cols.map((k) => f[k]), params.id).changes) fail("not found", 404);
  syncChannels(params.id);
  await engines.apply();
  return { ok: true };
});
route("DELETE /api/manage/hubs/:id", async ({ params }) => {
  if (!db.prepare("delete from hubs where id = ?").run(params.id).changes) fail("not found", 404);
  await engines.apply();
  return { ok: true };
});

function urlOk(v: unknown, schemes: string[], what: string): string | null {
  const s = str(v, 500);
  if (!s) return null;
  try { if (!schemes.includes(new URL(s.replace("{password}", "x")).protocol.replace(":", ""))) throw new Error(); }
  catch { fail(`${what}: enter a full address starting with ${schemes.map((x) => `${x}://`).join(" or ")}`); }
  return s;
}
route("POST /api/manage/cameras", async ({ body: b }) => {
  const kind = String(b.kind);
  if (kind !== "ip" && kind !== "webcam") fail("Camera type: IP camera or webcam. NVR cameras come from their recorder.");
  const name = str(b.name, 80) || fail("Name is required.");
  let source: Record<string, unknown>;
  if (kind === "webcam") source = { index: /^\d+$/.test(String(b.index ?? 0)) ? Number(b.index ?? 0) : str(b.index, 120) };
  else {
    source = { rtsp_url: urlOk(b.rtsp_url, ["rtsp", "rtsps", "http", "https"], "Video stream (RTSP)"),
      snapshot_url: urlOk(b.snapshot_url, ["http", "https"], "Snapshot address"), username: str(b.username, 60) || null };
    if (!source.rtsp_url && !source.snapshot_url) fail("Enter the camera's video stream (RTSP) or snapshot address.");
  }
  const id = newId("cam");
  const n = db.prepare("select coalesce(max(sort), 0) + 1 n from cameras").get() as { n: number };
  db.prepare("insert into cameras (id, name, kind, source, secret_enc, sort, hint, settings) values (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, name, kind, JSON.stringify(source), kind === "ip" ? encrypt(String(b.password ?? "")) : null, n.n, str(b.hint, 120) || null,
      JSON.stringify(b.settings && typeof b.settings === "object" ? b.settings : {}));
  return { ok: true, id };
});
route("PATCH /api/manage/cameras/:id", async ({ params, body: b }) => {
  const cur = db.prepare("select * from cameras where id = ?").get(params.id) as any ?? fail("not found", 404);
  const set: Record<string, unknown> = {};
  if (b.name !== undefined) set.name = str(b.name, 80) || fail("Name is required.");
  if (b.enabled !== undefined) { set.enabled = b.enabled ? 1 : 0; if (!b.enabled) set.ai_on = 0; }
  if (b.hint !== undefined) set.hint = str(b.hint, 120) || null;
  if (b.settings !== undefined) {
    if (typeof b.settings !== "object" || Array.isArray(b.settings)) fail("bad settings");
    set.settings = JSON.stringify(b.settings);
  }
  if (cur.kind !== "nvr" && ["rtsp_url", "snapshot_url", "username", "index"].some((k) => b[k] !== undefined)) {
    const s = JSON.parse(cur.source || "{}");
    if (cur.kind === "webcam") s.index = /^\d+$/.test(String(b.index ?? 0)) ? Number(b.index ?? 0) : str(b.index, 120);
    else {
      if (b.rtsp_url !== undefined) s.rtsp_url = urlOk(b.rtsp_url, ["rtsp", "rtsps", "http", "https"], "Video stream (RTSP)");
      if (b.snapshot_url !== undefined) s.snapshot_url = urlOk(b.snapshot_url, ["http", "https"], "Snapshot address");
      if (b.username !== undefined) s.username = str(b.username, 60) || null;
    }
    set.source = JSON.stringify(s);
  }
  if (cur.kind === "ip" && b.password !== undefined) set.secret_enc = encrypt(String(b.password ?? ""));
  const cols = Object.keys(set);
  if (cols.length) db.prepare(`update cameras set ${cols.map((c) => `${c} = ?`).join(", ")} where id = ?`).run(...cols.map((k) => set[k]), params.id);
  engines.snaps.delete(params.id);
  await engines.apply();
  return { ok: true };
});
route("DELETE /api/manage/cameras/:id", async ({ params }) => {
  const cur = db.prepare("select hub_id from cameras where id = ?").get(params.id) as { hub_id: string | null } ?? fail("not found", 404);
  if (cur.hub_id) fail("This camera belongs to an NVR. Switch it off instead, or lower the recorder's channel count.");
  db.prepare("delete from cameras where id = ?").run(params.id);
  await engines.apply();
  return { ok: true };
});

// test a connection: an NVR (one channel's picture) or a single camera; returns the picture to show
const dataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString("base64")}`;
function hubFromForm(b: any): Hub {
  const saved = b.id ? (db.prepare("select * from hubs where id = ?").get(b.id) as Hub | undefined) : undefined;
  const f = hubFields({ ...b, password: b.password === "" && saved ? undefined : b.password }, true) as any;
  return { id: "test", ...f, password_enc: f.password_enc ?? saved?.password_enc ?? null } as Hub;
}
route("POST /api/manage/hubs/test", async ({ body: b }) => {
  const h = hubFromForm(b), ch = int(b.channel ?? 1, 1, 128, "Channel");
  const src = hubChannelSource(h, ch);
  const errors: string[] = [];
  if (src.snapshot_url) {
    try { return { ok: true, via: "snapshot", picture: dataUrl(await new DigestClient(src.username ?? "", src.password ?? "").fetch(src.snapshot_url, 8000)) }; }
    catch (e) { errors.push(`Snapshot: ${(e as Error).message}`); }
  }
  if (src.rtsp_url) {
    try { return { ok: true, via: "rtsp", picture: dataUrl(await grabFrame(src.rtsp_url.replace("{password}", encodeURIComponent(src.password ?? "")))) }; }
    catch (e) { errors.push(`RTSP: ${(e as Error).message}`); }
  }
  return { ok: false, error: errors.join(" · ") || "No address to test" };
});
/** Find the recorder's channels (and their names): Dahua ChannelTitle / Hikvision ISAPI, else try each channel's snapshot. */
route("POST /api/manage/hubs/discover", async ({ body: b }) => {
  const h = hubFromForm(b), pw = decrypt(h.password_enc) ?? "", cl = new DigestClient(h.username, pw);
  const base = `${h.https ? "https" : "http"}://${h.host}:${h.http_port}`;
  const found: { channel: number; name: string }[] = [];
  try {
    if (h.brand === "dahua") {
      const t = (await cl.fetch(`${base}/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle`, 8000)).toString("utf-8");
      for (const m of t.matchAll(/ChannelTitle\[(\d+)\]\.Name=(.*)/g)) found.push({ channel: Number(m[1]) + 1, name: m[2].trim() });
    } else if (h.brand === "hikvision") {
      for (const p of ["/ISAPI/ContentMgmt/InputProxy/channels", "/ISAPI/System/Video/inputs/channels"]) {
        try {
          const t = (await cl.fetch(`${base}${p}`, 8000)).toString("utf-8");
          for (const m of t.matchAll(/<id>(\d+)<\/id>[\s\S]*?<name>([^<]*)<\/name>/g)) found.push({ channel: Number(m[1]), name: m[2].trim() });
          if (found.length) break;
        } catch { /* try the next */ }
      }
    }
  } catch (e) { if (/401/.test(String(e))) return { ok: false, error: "The recorder refused the user name / password." }; }
  if (!found.length) {                                       // probe channel pictures
    const max = int(b.probe ?? 16, 1, 64, "Channels to try");
    const res = await Promise.all(Array.from({ length: max }, (_, i) => i + 1).map(async (ch) => {
      const s = hubChannelSource(h, ch);
      try { if (s.snapshot_url) { await new DigestClient(s.username ?? "", s.password ?? "").fetch(s.snapshot_url, 6000); return ch; } } catch { /* none */ }
      return 0;
    }));
    for (const ch of res.filter(Boolean)) found.push({ channel: ch, name: `${h.name || "NVR"} ch ${ch}` });
  }
  if (!found.length) return { ok: false, error: "No channels found. Check the address, ports, user name and password." };
  return { ok: true, channels: found.sort((a, b) => a.channel - b.channel) };
});
route("POST /api/manage/cameras/test", async ({ body: b }) => {
  const saved = b.id ? cams().find((c) => c.id === b.id) : undefined;
  const c = { id: "test", src: {
    rtsp_url: str(b.rtsp_url, 500) || null, snapshot_url: str(b.snapshot_url, 500) || null, username: str(b.username, 60) || null,
    password: b.password === "" && saved ? saved.src.password : String(b.password ?? ""),
    webcam: b.kind === "webcam" ? (/^\d+$/.test(String(b.index ?? 0)) ? Number(b.index ?? 0) : String(b.index)) : null } } as Cam;
  try { return { ok: true, picture: dataUrl(await grabPicture(c)) }; }
  catch (e) { return { ok: false, error: (e as Error).message }; }
});

route("PUT /api/settings", async ({ body: b }) => {
  const s = getSettings();
  if (b.max_counters !== undefined) setSetting("max_counters", int(b.max_counters, 0, 64, "Counters at once"));
  if (b.retention_days !== undefined) setSetting("retention_days", int(b.retention_days, 1, 3650, "Days to keep clips"));
  if (b.clip_before_s !== undefined) setSetting("clip_before_s", int(b.clip_before_s, 5, 30, "Seconds before the event"));
  if (b.clip_after_s !== undefined) setSetting("clip_after_s", int(b.clip_after_s, 5, 30, "Seconds after the event"));
  if (b.alert_sound !== undefined) setSetting("alert_sound", !!b.alert_sound);
  if (b.keep_in_tray !== undefined) setSetting("keep_in_tray", !!b.keep_in_tray);
  if (b.pin !== undefined) {
    if (s.pin_hash && !pinOk(String(b.current_pin ?? ""))) fail("The current PIN is wrong.", 403);
    if (b.pin === null || b.pin === "") setSetting("pin_hash", null);
    else if (/^\d{4,8}$/.test(String(b.pin))) setSetting("pin_hash", hashPin(String(b.pin)));
    else fail("PIN: 4 to 8 digits.");
  }
  await engines.apply();
  return { ok: true };
});


route("GET /api/health", () => health());

// ------------------------------------------------------------------ backup / restore (database + photos folder)
const win = () => BrowserWindow.getAllWindows()[0];
route("POST /api/backup", async () => {
  const r = await dialog.showOpenDialog(win(), { title: "Choose where to save the backup", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const dest = path.join(r.filePaths[0], `JewelGuard-backup-${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  await db.backup(path.join(dest, "jewelguard.db"));
  fs.cpSync(PHOTOS, path.join(dest, "photos"), { recursive: true });
  fs.writeFileSync(path.join(dest, "backup.json"), JSON.stringify({ app: "NetraIQ JewelGuard", at: new Date().toISOString(), host: os.hostname() }));
  return { ok: true, path: dest };
});
route("POST /api/restore", async () => {
  const r = await dialog.showOpenDialog(win(), { title: "Choose a JewelGuard backup folder", properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const src = r.filePaths[0];
  if (!fs.existsSync(path.join(src, "backup.json")) || !fs.existsSync(path.join(src, "jewelguard.db"))) fail("That folder is not a JewelGuard backup (backup.json and jewelguard.db missing).");
  await engines.stopAll();
  closeDb();
  for (const f of ["-wal", "-shm"]) fs.rmSync(DB_FILE + f, { force: true });
  fs.copyFileSync(path.join(src, "jewelguard.db"), DB_FILE);
  fs.rmSync(PHOTOS, { recursive: true, force: true });
  if (fs.existsSync(path.join(src, "photos"))) fs.cpSync(path.join(src, "photos"), PHOTOS, { recursive: true });
  fs.mkdirSync(STAFF_DIR, { recursive: true });
  openDb();
  writeStaffIndex();
  setTimeout(() => { const { app } = require("electron"); app.relaunch(); app.exit(0); }, 500);  // fresh start with the restored data
  return { ok: true, restarting: true };
});
