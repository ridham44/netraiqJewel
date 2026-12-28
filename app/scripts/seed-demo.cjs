// Development only: "cameras" that play recorded videos and one counter using them, in a JewelGuard database (run the app
// once with JG_DATA=<folder> first so the database exists). The engine plays a file path given as the camera's stream
// address (engine/jg/camera.py), so no camera is needed.
//   node scripts/seed-demo.cjs <data folder> <videos folder>
// Demo shop: Counter 1 = overhead + face camera, also seen by Corner 1; Corner 2 = AI on, not part of a counter.
const path = require("node:path");
const Database = require("better-sqlite3");
const [dataDir, videos] = process.argv.slice(2);
if (!dataDir || !videos) { console.error("usage: node scripts/seed-demo.cjs <data folder> <videos folder>"); process.exit(1); }
const db = new Database(path.join(dataDir, "jewelguard.db"));
const v = (f) => path.resolve(videos, f);
const cam = db.prepare("insert or replace into cameras (id, name, kind, source, sort, hint, ai_on, settings) values (?, ?, 'ip', ?, ?, 'recorded video', ?, ?)");
cam.run("cam-demo-over", "Counter 1 overhead", JSON.stringify({ rtsp_url: v("shoplifting/shoplifting-15.mp4") }), 1, 0, "{}");
cam.run("cam-demo-face", "Counter 1 face", JSON.stringify({ rtsp_url: v("normal/normal-20.mp4") }), 2, 0, "{}");
cam.run("cam-demo-corner1", "Corner 1", JSON.stringify({ rtsp_url: v("shoplifting/shoplifting-37.mp4") }), 3, 0, "{}");
cam.run("cam-demo-corner2", "Corner 2", JSON.stringify({ rtsp_url: v("normal/normal-42.mp4") }), 4, 1, JSON.stringify({ jg: { role: "wide" } }));
const zones = { "cam-demo-over": {
  staff: [[0.55, 0.35], [1, 0.35], [1, 1], [0.75, 1]],
  customer: [[0, 0.35], [0.55, 0.35], [0.75, 1], [0, 1]] } };
db.prepare(`insert or replace into counters (id, name, overhead_camera_id, face_camera_id, zones, sort, settings)
  values ('ctr-demo', 'Demo counter', 'cam-demo-over', 'cam-demo-face', ?, 1, ?)`).run(JSON.stringify(zones), JSON.stringify({ views: ["cam-demo-corner1"] }));
console.log("demo: 4 cameras + 1 counter in", path.join(dataDir, "jewelguard.db"));
