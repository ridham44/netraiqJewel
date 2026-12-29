// Development only: SAMPLE notifications (one per category) with short clips and photos cut from the test videos, so the
// Notifications page can be seen before the detection milestones (M2/M3) produce real ones. Every title ends "(sample)".
//   node scripts/seed-samples.cjs <data folder> <ffmpeg.exe> <videos folder> [engine python.exe]
// With the engine's Python, the "moment" photos get real red marks from the pose model (engine/tools/mark_photo.py).
// Run scripts/seed-demo.cjs first (the counter "ctr-demo" must exist).
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const Database = require("better-sqlite3");
const [dataDir, ffmpeg, videos, python] = process.argv.slice(2);
if (!dataDir || !ffmpeg || !videos) { console.error("usage: node scripts/seed-samples.cjs <data folder> <ffmpeg.exe> <videos folder>"); process.exit(1); }

const db = new Database(path.join(dataDir, "jewelguard.db"));
const now = Date.now(), p = (n) => String(n).padStart(2, "0");
const at = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const day = at(now).slice(0, 10).replace(/-/g, ""), dir = path.join(dataDir, "events", day);
fs.mkdirSync(dir, { recursive: true });
const ff = (...a) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...a]);
const clip = (src, name, from = 0, secs = 10) => {
  ff("-ss", String(from), "-t", String(secs), "-i", path.join(videos, src), "-an", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path.join(dir, name));
  return `${day}/${name}`;
};
const still = (src, name, t, crop) => {
  ff("-ss", String(t), "-i", path.join(videos, src), "-frames:v", "1", ...(crop ? ["-vf", `crop=${crop},scale=240:240`] : []), "-q:v", "3", path.join(dir, name));
  return `${day}/${name}`;
};

/** Red marks for a photo from the pose model (the suspect's hands and box), or none without the engine's Python. */
const marksFor = (rel) => {
  if (!python) return [];
  const tool = path.resolve(__dirname, "..", "..", "engine", "tools", "mark_photo.py");
  return JSON.parse(execFileSync(python, [tool, path.join(dataDir, "events", rel)], { encoding: "utf-8" }).trim().split("\n").pop());
};

const ins = db.prepare(`insert or replace into events (id, counter_id, level, rule, ts, at, person_track, title, detail, timeline, face_photo, frame_photo, marks, status, resolved_at)
  values (@id, 'ctr-demo', @level, @rule, @ts, @at, @track, @title, @detail, @timeline, @face, @frame, @marks, @status, @resolved)`);
const addClip = db.prepare(`insert or replace into clips (id, event_id, counter_id, camera_role, file, start_ts, seconds, bytes) values (?, ?, 'ctr-demo', ?, ?, ?, ?, ?)`);
const ev = (o) => {
  const ts = (now - o.minsAgo * 60_000) / 1000;
  ins.run({ id: o.id, level: o.level, rule: o.rule, ts, at: at(ts * 1000), track: o.track ?? null, title: `${o.title} (sample)`, detail: o.detail ?? null,
    timeline: JSON.stringify((o.timeline ?? []).map(([s, text]) => ({ ts: ts + s, text }))), face: o.face ?? null, frame: o.frame ?? null,
    marks: JSON.stringify(o.frame ? marksFor(o.frame) : []),
    status: o.status ?? "new", resolved: o.resolved ?? null });
  for (const [role, file] of Object.entries(o.clips ?? {}))
    addClip.run(`${o.id}__${role}`, o.id, role, file, ts - 20, 10, fs.statSync(path.join(dataDir, "events", file)).size);
};

ev({ id: "sample-tray-short", level: "alarm", rule: "tray_short", minsAgo: 3, track: 1,
  title: "Tray 3 came back with 7 of 8 pieces", detail: "Gold rings tray, counter Demo. One ring is missing; it was last seen in customer #1's hand.",
  timeline: [[-180, "Tray 3 out of the display: 8 pieces"], [-95, "Ring picked up by customer #1"], [-40, "Customer #1's hand moved to the trouser pocket"], [0, "Tray 3 back: 7 pieces"]],
  face: still("shoplifting/shoplifting-15.mp4", "sample-tray-short_face.jpg", 4, "110:110:225:140"), frame: still("shoplifting/shoplifting-15.mp4", "sample-tray-short_frame.jpg", 6),
  clips: { overhead: clip("shoplifting/shoplifting-15.mp4", "sample-tray-short_overhead.mp4"), face: clip("normal/normal-20.mp4", "sample-tray-short_face.mp4") } });
ev({ id: "sample-left", level: "alarm", rule: "left_with_customer", minsAgo: 47, track: 4,
  title: "Bangle left the counter with customer #4, no bill", detail: "The bangle was in customer #4's hand when they walked out of the customer side. No bill within 5 minutes.",
  timeline: [[-300, "Bangle tray out: 6 pieces"], [-120, "Bangle tried on by customer #4"], [-10, "Customer #4 left the counter area"], [0, "No bill for this counter"]],
  face: still("shoplifting/shoplifting-26.mp4", "sample-left_face.jpg", 3, "140:140:250:80"),
  clips: { overhead: clip("shoplifting/shoplifting-26.mp4", "sample-left_overhead.mp4") } });
ev({ id: "sample-conceal", level: "warning", rule: "concealment", minsAgo: 95, track: 2, status: "seen",
  title: "Hand holding a piece went to the jacket pocket", detail: "Hiding-gesture score 0.81. The piece was not seen again for 12 s. Check the clip.",
  timeline: [[-12, "Customer #2 holding an earring"], [-3, "Hand moved to the jacket pocket"], [0, "Earring not visible any more"]],
  frame: still("shoplifting/shoplifting-37.mp4", "sample-conceal_frame.jpg", 5),
  clips: { overhead: clip("shoplifting/shoplifting-37.mp4", "sample-conceal_overhead.mp4") } });
ev({ id: "sample-swap", level: "alarm", rule: "tray_swap", minsAgo: 18, track: 3,
  title: "Tray 2: 1 shop piece replaced", detail: "The tray came back with 6 pieces, but only 5 carry a shop tag (it went out with 6). An untagged ring may have been put back in place of a shop ring.",
  timeline: [[-240, "Tray 2 out: 6 pieces (6 with a shop tag)"], [-150, "Customer #3 took off an untagged ring (own jewellery)"], [-90, "Customer #3 tried a shop ring"], [0, "Tray 2 back: 6 pieces (5 with a shop tag)"]],
  frame: still("shoplifting/shoplifting-48.mp4", "sample-swap_frame.jpg", 5),
  clips: { overhead: clip("shoplifting/shoplifting-48.mp4", "sample-swap_overhead.mp4") } });
ev({ id: "sample-tag", level: "warning", rule: "tag_removed", minsAgo: 64, track: 5,
  title: "Shop tag gone from a ring in a customer's hand", detail: "Ring R-118 had a shop tag; customer #5 holds it and the tag is not seen any more. Check the clip.",
  timeline: [[-20, "Customer #5 holding shop ring R-118 (tag seen)"], [-4, "Tag no longer seen"], [0, "Warning raised"]],
  clips: { overhead: clip("shoplifting/shoplifting-70.mp4", "sample-tag_overhead.mp4") } });
ev({ id: "sample-manual", level: "manual", rule: "manual", minsAgo: 140, status: "seen",
  title: "Clip saved by staff", detail: "Saved from the Live page.", clips: { overhead: clip("normal/normal-31.mp4", "sample-manual_overhead.mp4") } });
ev({ id: "sample-cam-off", level: "system", rule: "camera_offline", minsAgo: 300, status: "seen", resolved: at(now - 288 * 60_000),
  title: "Demo counter: face camera offline", detail: "Demo face camera (video) sends no pictures (RTSP stream ended). Back at 11:12." });
ev({ id: "sample-restart", level: "system", rule: "engine_restarted", minsAgo: 1500,
  title: "Demo counter: AI stopped and is being restarted", detail: "The counter's AI stopped unexpectedly (exit code 1)." });
db.prepare(`insert or replace into reviews (event_id, verdict, note) values ('sample-left', 'false', 'Bill 1043 was made at the next counter (sample).')`).run();
db.prepare(`update events set status = 'reviewed' where id = 'sample-left'`).run();
console.log("sample notifications added:", db.prepare("select count(*) n from events where id like 'sample-%'").get().n);
