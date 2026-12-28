// Development only: adds two "cameras" that play recorded videos and one counter using them, to a JewelGuard database
// (run the app once with JG_DATA=<folder> first so the database exists). The engine plays a file path given as the
// camera's stream address (engine/jg/camera.py), so no camera is needed.
//   node scripts/seed-demo.cjs <data folder> <overhead video> [face video]
const path = require("node:path");
const Database = require("better-sqlite3");
const [dataDir, overhead, face] = process.argv.slice(2);
if (!dataDir || !overhead) { console.error("usage: node scripts/seed-demo.cjs <data folder> <overhead video> [face video]"); process.exit(1); }
const db = new Database(path.join(dataDir, "jewelguard.db"));
const cam = db.prepare("insert or replace into cameras (id, name, kind, source, sort, hint) values (?, ?, 'ip', ?, ?, ?)");
cam.run("cam-demo-over", "Demo overhead (video)", JSON.stringify({ rtsp_url: path.resolve(overhead) }), 1, "recorded video");
if (face) cam.run("cam-demo-face", "Demo face camera (video)", JSON.stringify({ rtsp_url: path.resolve(face) }), 2, "recorded video");
const zones = { overhead: {
  staff: [[0.55, 0.35], [1, 0.35], [1, 1], [0.75, 1]],
  customer: [[0, 0.35], [0.55, 0.35], [0.75, 1], [0, 1]] } };
db.prepare(`insert or replace into counters (id, name, overhead_camera_id, face_camera_id, zones, sort) values ('ctr-demo', 'Demo counter', 'cam-demo-over', ?, ?, 1)`)
  .run(face ? "cam-demo-face" : null, JSON.stringify(zones));
console.log("demo cameras + counter added to", path.join(dataDir, "jewelguard.db"));
