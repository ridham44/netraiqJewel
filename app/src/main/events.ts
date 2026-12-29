// Notifications: alarms, warnings, clips saved by hand, and system notices, in the `events` table.
//
// Where they come from
//   * the site engine: writes slots/_site/events/<id>.json plus its pictures and clips next to it:
//       { id, counter, level: alarm|warning|manual, rule, ts, at, title, detail, timeline: [{ts, text}], tray_id, piece_id,
//         person_track, face_photo: "<file>.jpg", frame_photo: "<file>.jpg", marks: [{kind: hands|person|piece, box}],
//         clips: [{ role: overhead|face, file: "<file>.mp4", start_ts, seconds }] }
//     importEngineEvents() moves the files to events/<YYYYMMDD>/ and adds the rows (once).
//     Tray records (slots/_site/trays/*.json) go to the `trays` table the same way: importTrays().
//   * the app itself: system notices (a camera stopped sending pictures, a counter's AI stopped and was restarted).
//
// The system never accuses anybody: every alarm / warning is evidence for the manager, who marks it real or false
// (`reviews`; those verdicts are also training data, design section 9).
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { db } from "./db";
import { errText, fileLog } from "./log";
import { EVENTS_DIR, LOGS, SLOTS } from "./paths";

const log = fileLog("events", path.join(LOGS, "app.log"));

export type Level = "alarm" | "warning" | "manual" | "system";
/** The categories on the Notifications page, in the order shown. `rule` is the category key. */
export const CATEGORIES: { key: string; level: Level; title: string; hint: string }[] = [
  { key: "tray_short", level: "alarm", title: "Tray came back short",
    hint: "A tray went back with fewer pieces than it went out with." },
  { key: "left_with_customer", level: "alarm", title: "Piece left with a customer",
    hint: "A piece ended with a customer and no bill was made for it." },
  { key: "tray_swap", level: "alarm", title: "Shop piece swapped",
    hint: "A tray came back with as many pieces but fewer shop tags: an untagged piece was left in place of a shop piece." },
  { key: "concealment", level: "warning", title: "Hiding gesture",
    hint: "A customer's hand holding a piece went to a pocket, bag, sleeve, mouth or under the counter. Check the clip." },
  { key: "tag_removed", level: "warning", title: "Shop tag removed",
    hint: "A shop piece's tag disappeared while a customer held or wore it. Check the clip." },
  { key: "manual", level: "manual", title: "Clip saved by staff",
    hint: "Someone pressed \"Save clip\" for this counter." },
  { key: "camera_offline", level: "system", title: "Camera offline",
    hint: "A counter camera stopped sending pictures. Nothing is watched while it is off." },
  { key: "engine_restarted", level: "system", title: "Counter AI restarted",
    hint: "A counter's AI stopped unexpectedly and was started again." },
];
export const categoryOf = (rule: string) => CATEGORIES.find((c) => c.key === rule);

const localAt = (ms = Date.now()) => {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// ------------------------------------------------------------------ system notices
/** A system notice from the app (no clip). Returns its id. */
export function systemNotice(counterId: string | null, rule: string, title: string, detail: string): string {
  const id = `sys-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  db.prepare(`insert into events (id, counter_id, level, rule, ts, at, title, detail) values (?, ?, 'system', ?, ?, ?, ?, ?)`)
    .run(id, counterId, rule, Date.now() / 1000, localAt(), title, detail);
  log.info(`notice: ${title} (${detail})`);
  return id;
}
/** An open "camera offline" notice gets its end time when the camera is back. */
export function resolveNotice(id: string, note: string) {
  db.prepare("update events set resolved_at = ?, detail = coalesce(detail, '') || ? where id = ? and resolved_at is null")
    .run(localAt(), ` ${note}`, id);
}

// ------------------------------------------------------------------ events written by the engines (M2+)
/** Red marks from an engine event file: {kind: hands | person | piece, box: [x1, y1, x2, y2] fractions}, checked. */
export function cleanMarks(v: unknown): { kind: string; box: number[] }[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).filter((m) => m && ["hands", "person", "piece"].includes(m.kind) && Array.isArray(m.box) && m.box.length === 4
    && m.box.every((x: unknown) => typeof x === "number" && x >= 0 && x <= 1)).map((m) => ({ kind: m.kind, box: m.box.map((x: number) => Math.round(x * 1e4) / 1e4) }));
}
const SAFE = /^[\w.-]{1,120}$/;
export function importEngineEvents() {
  if (!fs.existsSync(SLOTS)) return;
  const known = db.prepare("select 1 from events where id = ?");
  const counterOk = db.prepare("select 1 from counters where id = ?");
  {
    const dir = path.join(SLOTS, "_site", "events");
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const file = path.join(dir, f);
      try {
        const e = JSON.parse(fs.readFileSync(file, "utf-8"));
        if (!e.done) continue;                                    // the engine sets done once every clip is written
        const counter = String(e.counter ?? "");
        if (!counterOk.get(counter)) {                              // the counter was deleted meanwhile: nowhere to show it
          for (const n of [f, e.face_photo, e.frame_photo, ...(Array.isArray(e.clips) ? e.clips.map((c: any) => c?.file) : [])])
            if (typeof n === "string" && SAFE.test(n)) fs.rmSync(path.join(dir, n), { force: true });
          continue;
        }
        const id = `${counter}__${e.id}`;
        if (!SAFE.test(String(e.id)) || known.get(id)) { fs.rmSync(file, { force: true }); continue; }
        const day = String(e.at ?? localAt()).slice(0, 10).replace(/-/g, "");
        fs.mkdirSync(path.join(EVENTS_DIR, day), { recursive: true });
        const take = (name: unknown): string | null => {
          if (typeof name !== "string" || !SAFE.test(name)) return null;
          const src = path.join(dir, name);
          if (!fs.existsSync(src)) return null;
          const rel = `${day}/${counter}_${name}`;
          fs.renameSync(src, path.join(EVENTS_DIR, rel));
          return rel;
        };
        const level: Level = ["alarm", "warning", "manual"].includes(e.level) ? e.level : "warning";
        db.transaction(() => {
          db.prepare(`insert into events (id, counter_id, level, rule, ts, at, tray_id, piece_id, person_track, title, detail, timeline, face_photo, frame_photo, marks)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, counter, level, String(e.rule ?? level), Number(e.ts) || Date.now() / 1000,
            String(e.at ?? localAt()), e.tray_id ?? null, e.piece_id ?? null, Number.isInteger(e.person_track) ? e.person_track : null,
            String(e.title ?? categoryOf(String(e.rule))?.title ?? "Notification").slice(0, 200), e.detail ? String(e.detail).slice(0, 2000) : null,
            JSON.stringify(Array.isArray(e.timeline) ? e.timeline.slice(0, 100) : []), take(e.face_photo), take(e.frame_photo), JSON.stringify(cleanMarks(e.marks)));
          for (const c of Array.isArray(e.clips) ? e.clips : []) {
            const rel = take(c.file);
            if (!rel) continue;
            db.prepare(`insert into clips (id, event_id, counter_id, camera_role, file, start_ts, seconds, bytes) values (?, ?, ?, ?, ?, ?, ?, ?)`)
              .run(`${id}__${c.role}`, id, counter, c.role === "face" ? "face" : "overhead", rel, Number(c.start_ts) || 0, Number(c.seconds) || 0,
                fs.statSync(path.join(EVENTS_DIR, rel)).size);
          }
        })();
        fs.rmSync(file, { force: true });
        log.info(`notification from ${counter}: ${level} ${e.rule} ${e.title ?? ""}`);
      } catch (err) { log.warn(`event ${file}: ${errText(err)}`); }
    }
  }
}

/** Tray records: out, counted again, back. Each change is one file; a later one updates the same row. */
export function importTrays() {
  const dir = path.join(SLOTS, "_site", "trays");
  if (!fs.existsSync(dir)) return;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs)) {
    const file = path.join(dir, f);
    try {
      const r = JSON.parse(fs.readFileSync(file, "utf-8"));
      const ok = SAFE.test(String(r.id)) && num(r.out_at) !== null && ["open", "returned", "short", "unsure"].includes(r.status)
        && db.prepare("select 1 from counters where id = ?").get(String(r.counter));
      const take = (name: unknown): string | null => {
        if (typeof name !== "string" || !SAFE.test(name) || !fs.existsSync(path.join(dir, name))) return null;
        if (!ok) { fs.rmSync(path.join(dir, name), { force: true }); return null; }
        fs.mkdirSync(path.join(EVENTS_DIR, "trays"), { recursive: true });
        fs.renameSync(path.join(dir, name), path.join(EVENTS_DIR, "trays", name));
        return `trays/${name}`;
      };
      const out = take(r.out_photo), back = take(r.back_photo);
      if (ok) db.prepare(`insert into trays (id, counter_id, out_at, back_at, count_out, count_back, status, out_photo, back_photo) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set back_at = excluded.back_at, count_out = excluded.count_out, count_back = excluded.count_back, status = excluded.status,
          out_photo = coalesce(excluded.out_photo, out_photo), back_photo = coalesce(excluded.back_photo, back_photo)`)
        .run(r.id, r.counter, r.out_at, num(r.back_at), num(r.count_out), num(r.count_back) ?? num(r.count_now), r.status, out, back);
      fs.rmSync(file, { force: true });
    } catch (err) { log.warn(`tray ${file}: ${errText(err)}`); fs.renameSync(file, `${file}.bad`); }
  }
}
/** The engine starts anew: trays it had open cannot be followed any more. */
export function closeOpenTrays() {
  importTrays();
  db.prepare("update trays set status = 'unsure', back_at = coalesce(back_at, ?) where status = 'open'").run(Date.now() / 1000);
}
export function recentTrays(counterId: string, limit = 6) {
  return db.prepare("select id, out_at, back_at, count_out, count_back, status, out_photo, back_photo from trays where counter_id = ? order by out_at desc limit ?").all(counterId, limit);
}

// ------------------------------------------------------------------ the page
/** from / to: unix seconds (the page sends a date range: from 00:00 of the first day to the end of the last day). */
export type ListQuery = { category?: string | null; level?: string | null; status?: string | null; counter?: string | null; from: number; to: number; limit?: number };
export function listNotifications(q: ListQuery) {
  const where: string[] = ["e.ts >= ?", "e.ts < ?"], args: unknown[] = [q.from, q.to];
  if (q.category) { where.push("e.rule = ?"); args.push(q.category); }
  if (q.level) { where.push("e.level = ?"); args.push(q.level); }
  if (q.counter) { where.push("e.counter_id = ?"); args.push(q.counter); }
  if (q.status === "unread") where.push("e.status = 'new'");
  else if (q.status === "unreviewed") where.push("e.level in ('alarm','warning') and r.event_id is null");
  const rows = db.prepare(`select e.*, k.name as counter_name, r.verdict, r.note as review_note, r.at as reviewed_at
      from events e left join counters k on k.id = e.counter_id left join reviews r on r.event_id = e.id
      where ${where.join(" and ")} order by e.ts desc limit ?`).all(...args, Math.min(500, q.limit ?? 200)) as any[];
  const clips = db.prepare("select event_id, camera_role, file, seconds, keep from clips where event_id = ?");
  return rows.map((r) => ({
    id: r.id, level: r.level, category: r.rule, category_title: categoryOf(r.rule)?.title ?? r.rule, counter_id: r.counter_id,
    counter_name: r.counter_name ?? null, ts: r.ts, at: r.at, title: r.title, detail: r.detail, timeline: JSON.parse(r.timeline || "[]"),
    face_photo: r.face_photo, frame_photo: r.frame_photo, marks: JSON.parse(r.marks || "[]"), person_track: r.person_track, status: r.status, seen_at: r.seen_at,
    resolved_at: r.resolved_at, review: r.verdict ? { verdict: r.verdict, note: r.review_note, at: r.reviewed_at } : null,
    clips: (clips.all(r.id) as any[]).map((c) => ({ role: c.camera_role, file: c.file, seconds: c.seconds, keep: !!c.keep })),
  }));
}
/** Counts per category in the date range: total, unread, and alarms / warnings still waiting for a review. */
export function categoryCounts(from: number, to: number) {
  const rows = db.prepare(`select e.rule, count(*) n, sum(e.status = 'new') unread, sum(e.level in ('alarm','warning') and r.event_id is null) open
      from events e left join reviews r on r.event_id = e.id where e.ts >= ? and e.ts < ? group by e.rule`).all(from, to) as any[];
  const by = new Map(rows.map((r) => [r.rule, r]));
  const known = CATEGORIES.map((c) => ({ ...c, count: by.get(c.key)?.n ?? 0, unread: by.get(c.key)?.unread ?? 0, open: by.get(c.key)?.open ?? 0 }));
  const other = rows.filter((r) => !categoryOf(r.rule)).map((r) => ({ key: r.rule, level: "warning" as Level, title: r.rule, hint: "", count: r.n, unread: r.unread, open: r.open }));
  return [...known, ...other];
}
export function unreadSummary() {
  const r = db.prepare(`select count(*) n, sum(level = 'alarm') alarms, sum(level = 'warning') warnings, max(ts) last from events where status = 'new'`).get() as any;
  const latest = db.prepare(`select e.id, e.level, e.rule, e.title, e.at, k.name counter_name from events e left join counters k on k.id = e.counter_id
      where e.status = 'new' order by e.ts desc limit 1`).get() as any;
  return { unread: r.n ?? 0, alarms: r.alarms ?? 0, warnings: r.warnings ?? 0, latest: latest ?? null };
}
