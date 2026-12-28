// SQLite on the client PC (mechanism from NetraIQ WorkPass desktop/src/main/db.ts: numbered migrations at start, settings
// as JSON rows). Tables: see docs/M1-proposal.md section 3. hubs / cameras / staff / staff_photos are WorkPass's.
import Database from "better-sqlite3";
import { DB_FILE } from "./paths";

const MIGRATIONS: string[] = [
  `create table settings (key text primary key, value text not null);
   create table hubs (
     id text primary key, name text not null, brand text not null default 'dahua', host text not null,
     https integer not null default 0, http_port integer not null default 80, rtsp_port integer not null default 554,
     username text not null default 'admin', password_enc blob, channels integer not null default 8,
     rtsp_template text, snapshot_template text, created_at text not null default (datetime('now')));
   create table cameras (
     id text primary key, name text not null, kind text not null check (kind in ('nvr','ip','webcam')),
     hub_id text references hubs(id) on delete cascade, channel integer,
     source text not null default '{}', secret_enc blob, enabled integer not null default 1, ai_on integer not null default 0,
     sort integer not null default 0, hint text, settings text not null default '{}',
     created_at text not null default (datetime('now')));
   create table staff (id text primary key, name text not null, role text, consent integer not null default 1,
     created_at text not null default (datetime('now')));
   create table staff_photos (id integer primary key, staff_id text not null references staff(id) on delete cascade,
     file text not null, camera_face text, created_at text not null default (datetime('now')));

   create table counters (
     id text primary key, name text not null,
     overhead_camera_id text references cameras(id) on delete set null,
     face_camera_id     text references cameras(id) on delete set null,
     billing_camera_id  text references cameras(id) on delete set null,
     zones text not null default '{}',      -- {overhead: {staff, customer, tray_area, billing, case}, face: {staff, customer}} 0..1
     enabled integer not null default 1, sort integer not null default 0,
     settings text not null default '{}',
     created_at text not null default (datetime('now')));
   create table trays (
     id text primary key, counter_id text not null references counters(id) on delete cascade,
     out_at real not null, back_at real, count_out integer, count_back integer,
     status text not null check (status in ('open','returned','short','unsure')),
     out_photo text, back_photo text);
   create table pieces (
     id text primary key, tray_id text references trays(id) on delete cascade, counter_id text not null,
     kind text, first_at real not null, last_at real,
     end_state text check (end_state in ('on_tray','returned','cased_by_staff','billed','missing','unknown')),
     holders text not null default '[]');
   create table events (
     id text primary key, counter_id text not null references counters(id) on delete cascade,
     level text not null check (level in ('alarm','warning','manual')),
     rule text not null, ts real not null, at text not null,
     tray_id text, piece_id text, person_track integer,
     title text not null, detail text, timeline text not null default '[]',
     face_photo text, frame_photo text,
     status text not null default 'new' check (status in ('new','seen','reviewed')));
   create index events_ts on events(ts);
   create table clips (
     id text primary key, event_id text references events(id) on delete cascade, counter_id text not null,
     camera_role text not null check (camera_role in ('overhead','face')),
     file text not null, start_ts real not null, seconds real not null, bytes integer not null,
     keep integer not null default 0, created_at text not null default (datetime('now')));
   create table reviews (
     event_id text primary key references events(id) on delete cascade,
     verdict text not null check (verdict in ('real','false','unsure')),
     note text, at text not null default (datetime('now')));
   create table bills (
     id text primary key, counter_id text, ts real not null, at text not null,
     items integer, source text not null check (source in ('manual','csv','pos')), ref text);
   create index bills_ts on bills(ts);`,
  // 2: Notifications page: system notices too (camera offline, counter AI restarted), "seen" time, resolved time
  `create table events_new (
     id text primary key, counter_id text references counters(id) on delete cascade,
     level text not null check (level in ('alarm','warning','manual','system')),
     rule text not null, ts real not null, at text not null,
     tray_id text, piece_id text, person_track integer,
     title text not null, detail text, timeline text not null default '[]',
     face_photo text, frame_photo text,
     status text not null default 'new' check (status in ('new','seen','reviewed')),
     seen_at text, resolved_at text);
   insert into events_new (id, counter_id, level, rule, ts, at, tray_id, piece_id, person_track, title, detail, timeline, face_photo, frame_photo, status)
     select id, counter_id, level, rule, ts, at, tray_id, piece_id, person_track, title, detail, timeline, face_photo, frame_photo, status from events;
   drop table events;
   alter table events_new rename to events;
   create index events_ts on events(ts);
   create index events_rule on events(rule, ts);`,
  // 3: red marks on "the moment" photo (where to look: the suspect's hands, the person, a piece), fractions of the photo
  `alter table events add column marks text not null default '[]';`,
];

export let db: Database.Database;

export function openDb() {
  db = new Database(DB_FILE);
  db.pragma("journal_mode = WAL");
  // migrations first, with foreign keys off: rebuilding a table must not cascade-delete the rows that point at it
  db.pragma("foreign_keys = OFF");
  const v = db.pragma("user_version", { simple: true }) as number;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.transaction(() => { db.exec(MIGRATIONS[i]); db.pragma(`user_version = ${i + 1}`); })();
  }
  db.pragma("foreign_keys = ON");
  return db;
}
export function closeDb() { try { db?.close(); } catch { /* closed */ } }

// ------------------------------------------------------------------ app settings
export type Settings = {
  max_counters: number;          // counters analysed at once (0 = no limit; free memory still checked)
  retention_days: number;        // clips older than this are deleted unless kept
  clip_before_s: number; clip_after_s: number;
  alert_sound: boolean;
  phone_alerts: boolean;         // off by default: the app never goes online unless this is switched on (not built yet)
  keep_in_tray: boolean; pin_hash: string | null;
};
export const DEFAULTS: Settings = {
  max_counters: 0, retention_days: 30, clip_before_s: 20, clip_after_s: 10, alert_sound: true, phone_alerts: false,
  keep_in_tray: false, pin_hash: null,
};
export const counterCap = (s: Settings = getSettings()) => (s.max_counters > 0 ? s.max_counters : Infinity);
export function getSettings(): Settings {
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const r of db.prepare("select key, value from settings").all() as { key: string; value: string }[]) {
    try { out[r.key] = JSON.parse(r.value); } catch { /* bad row */ }
  }
  return out as Settings;
}
export function setSetting<K extends keyof Settings>(k: K, v: Settings[K]) {
  db.prepare("insert into settings(key, value) values (?, ?) on conflict(key) do update set value = excluded.value").run(k, JSON.stringify(v));
}
