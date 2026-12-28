# JewelGuard: proposed folder structure and data model (before M1)

Status: proposal, waiting for OK. Based on reading NetraIQ WorkPass (`ridham44/netraiqv3`, branch `workpass-pi`,
commit 8368f6e), cloned read-only at `E:\netraiqv3-clean`.

## 1. What I found in WorkPass and what we reuse

| WorkPass part | What it does | JewelGuard use |
|---|---|---|
| `desktop/src/main/engine.ts` | one Python process per AI camera, free port + token on 127.0.0.1, crash restart with backoff, polls `/api/cabin`, imports JSON files the engine writes into `slots/<id>/` | **copy + change**: one process per **counter** (2 cameras), import events / clips instead of samples |
| `desktop/src/main/cameras.ts` | hubs (Dahua / Hikvision NVR) + cameras, RTSP / snapshot URLs, passwords via `safeStorage` (DPAPI), writes the slot folder (`cabin.yaml`, `camera.secret`, models junction) | **copy as is**; add `counters.ts` that writes `slots/<counter>/counter.yaml` |
| `desktop/src/main/db.ts` | SQLite (better-sqlite3), WAL, numbered migrations, settings as JSON rows | **copy the mechanism**; new tables below |
| `media.ts`, `digest.ts`, `log.ts`, `paths.ts`, `health.ts`, `index.ts` | local picture server with token, Digest login for snapshots, logs, folders, tray, single instance, CSP / no remote content | **copy**, rename to JewelGuard (own `%APPDATA%\NetraIQ JewelGuard` so WorkPass is untouched) |
| renderer `ui/*`, `Cameras.tsx`, `Setup.tsx`, `Staff.tsx`, `Counter.tsx` (line drawing) | UI kit, NVR setup, staff enrolment, lines drawn on the picture | **copy** UI kit, Cameras / Setup / Staff; `Counter.tsx` line drawing becomes a **polygon zone editor** |
| `engine/cabin_monitor.py` `Camera` class | RTSP over TCP, D3D11 decode, webcam, replay a file at real speed (tests) | **copy** into `engine/jg/camera.py`, add frame timestamps + 2 cameras |
| `cabin_monitor.py` `_gpu_pose` / `pose_track` | YOLO11-pose + ByteTrack, OpenVINO on Intel GPU with CPU fallback | **copy** into `engine/jg/people.py` |
| `engine/faces.py` | YuNet + AuraFace / SFace, face quality, `Snapshots` (sharp NVR picture) | **copy as is** |
| `engine/alerts.py` staff part (`_staff_load`, `_rank`) | staff embeddings from `photos/staff/index.json`, shared cache | **extract** into `engine/jg/staffdb.py` |
| `cabin_monitor.py` `photo_step` / `face_portrait` | best face photo from the sharp snapshot | **adapt** into `engine/jg/evidence.py` |

`cabin_monitor.py` is a 2,239-line module that loads its config and models at import time, so it cannot be imported
piece by piece. I will **copy** the parts above into small modules (with a header naming the WorkPass file and commit)
rather than import it. WorkPass itself is not touched.

## 2. Where the code goes

In this repository (`ridham44/netraiqJewel`), not in netraiqv3, so WorkPass keeps working untouched.

```
NetraiqJewel/
  README.md                          client README (install, cameras, zones, staff, alarms)  [M5]
  LICENSES-MODELS.md                 every model + dataset with its licence
  Jewellery-Theft-Detection - Idea and Build Prompt.txt
  docs/                              this proposal, signage text, test reports
  app/                               Electron + React + SQLite (from netraiqv3 desktop/)
    package.json  electron-builder.yml  tsconfig.json  vite.config.ts
    scripts/  build.mjs  prepare-engine.ps1
    src/main/
      index.ts  paths.ts  log.ts  media.ts  digest.ts  health.ts      copied
      db.ts                       migrations (tables in section 3)
      cameras.ts                  copied (hubs, cameras, safeStorage)
      counters.ts                 NEW counters + zones -> slots/<counter>/counter.yaml
      engine.ts                   adapted: one engine per counter
      events.ts                   NEW import events / clips / photos from slots, retention clean-up
      billing.ts                  NEW (M4) manual "Bill done" + CSV folder watcher
      api.ts                      IPC routes
    src/preload/index.ts
    src/renderer/
      pages/  Live  Counters  Alarms  Staff  Cameras  Settings  Health
      components/  ZoneEditor  ClipPlayer  Timeline  (+ copied ui/*)
  engine/                            Python, one process per counter
    jewelguard.py                  entry: read counter.yaml, start cameras, analysis loop, local API
    counter.yaml                   defaults (thresholds, models, buffer)
    tracker.yaml
    requirements.txt
    jg/
      camera.py      2 cameras per counter (overhead required, face optional), timestamps
      people.py      YOLO pose + ByteTrack (OpenVINO first)
      zones.py       polygons, point-in-zone, side of counter
      roles.py       staff / customer: zone -> staff face -> uniform; default customer
      faces.py       copied from WorkPass
      staffdb.py     staff embeddings (from alerts.py)
      hands.py       MediaPipe Hands on the overhead camera              [M2]
      detectors/     one interface; zero-shot now, trained model later  [M2]
        base.py  yolo_world.py  owlv2.py  trained.py
      trays.py       tray in / out counting                              [M2]
      ringbuffer.py  last 30 s per camera + clip writer                  [M2]
      custody.py     piece-in-hand + rules state machine                 [M3]
      concealment.py pose-rule score, slot for a video model             [M4]
      evidence.py    clip pair + face photo + timeline -> event files    [M2/M3]
      api.py         Flask on 127.0.0.1 with token (as WorkPass)
      perf.py        PERF line every minute (fps, memory, cpu)
    tools/  fetch_models.py  export_openvino.py
    tests/  unit tests for zones, roles, trays, custody (no camera needed)
  training/                          [M5]
    datasets.md      Kaggle / Roboflow / HF sources + licence of each
    export_frames.py frames -> CVAT / Label Studio
    kaggle/          detector + concealment notebooks (Kaggle free GPU)
    evaluate.py      replay videos -> recall, precision, false alarms per hour per counter
```

## 3. Data model (SQLite, `%APPDATA%\NetraIQ JewelGuard\jewelguard.db`)

Copied from WorkPass unchanged: `settings`, `hubs`, `cameras`, `staff`, `staff_photos`.

```sql
create table counters (
  id text primary key, name text not null,
  overhead_camera_id text not null references cameras(id),
  face_camera_id     text references cameras(id),          -- optional
  billing_camera_id  text references cameras(id),          -- optional (or a billing zone)
  zones text not null default '{}',     -- {staff:[[x,y]..], customer:[..], tray_area:[..], billing:[..], case:[..]} 0..1 of the overhead frame
  enabled integer not null default 1, sort integer not null default 0,
  settings text not null default '{}',  -- per-counter thresholds (override Settings)
  created_at text not null default (datetime('now')));

create table trays (                    -- one row per tray trip: out of the display -> back
  id text primary key, counter_id text not null references counters(id) on delete cascade,
  out_at real not null, back_at real,
  count_out integer, count_back integer,
  status text not null check (status in ('open','returned','short','unsure')),
  out_photo text, back_photo text);

create table pieces (                   -- one row per piece seen leaving a tray
  id text primary key, tray_id text references trays(id) on delete cascade, counter_id text not null,
  kind text,                            -- ring | chain | bangle | earring | ...
  first_at real not null, last_at real,
  end_state text check (end_state in ('on_tray','returned','cased_by_staff','billed','missing','unknown')),
  holders text not null default '[]');  -- [{at, role: staff|customer, track}] (who held it, in order)

create table events (                   -- alarms, warnings, manual clips
  id text primary key, counter_id text not null references counters(id) on delete cascade,
  level text not null check (level in ('alarm','warning','manual')),
  rule  text not null,                  -- tray_short | left_with_customer | concealment | manual
  ts real not null, at text not null,
  tray_id text, piece_id text, person_track integer,
  title text not null, detail text,
  timeline text not null default '[]',  -- [{ts, text}] e.g. "tray out 8 pieces 14:02:10"
  face_photo text, frame_photo text,
  status text not null default 'new' check (status in ('new','seen','reviewed')));
create index events_ts on events(ts);

create table clips (
  id text primary key, event_id text references events(id) on delete cascade, counter_id text not null,
  camera_role text not null check (camera_role in ('overhead','face')),
  file text not null, start_ts real not null, seconds real not null, bytes integer not null,
  keep integer not null default 0,      -- 1 = kept as evidence, never auto-deleted
  created_at text not null default (datetime('now')));

create table reviews (                  -- the manager's verdict; also training labels
  event_id text primary key references events(id) on delete cascade,
  verdict text not null check (verdict in ('real','false','unsure')),
  note text, at text not null default (datetime('now')));

create table bills (                    -- M4: manual button, CSV import, later the POS
  id text primary key, counter_id text, ts real not null, at text not null,
  items integer, source text not null check (source in ('manual','csv','pos')), ref text);
create index bills_ts on bills(ts);
```

Settings keys (JSON rows, as WorkPass): `retention_days` (30), `clip_before_s` (20), `clip_after_s` (10),
`alert_sound` (on), `phone_alerts` (off; off by default and never used without internet consent), `max_counters`,
`pin_hash`, `tray_short_confirm_s`, `concealment_warn` (on).

## 4. Engine <-> app contract (same pattern as WorkPass)

* App writes `slots/<counter>/counter.yaml` (cameras, zones, thresholds) + `overhead.secret` / `face.secret`; starts
  `python engine/jewelguard.py` with `JG_HOME`, `ENGINE_PORT`, `ENGINE_TOKEN`, `STAFF_DIR`.
* Engine serves on 127.0.0.1 with the token: `/api/state` (people with role, hands, pieces, trays, fps),
  `/frame.jpg?cam=overhead|face` (with overlays), `POST /api/clip` (manual save), `POST /api/bill`.
* Engine writes events as `events/<id>.json` + `<id>_overhead.mp4` + `<id>_face.mp4` + `<id>_face.jpg`; the app
  imports them into SQLite and `clips/` (as WorkPass imports `faces/` and `counts/`), then plays the popup and sound.

## 5. Two design choices to confirm

1. **Rolling buffer.** Recommended: `ffmpeg` copies each camera's RTSP stream into 2 s segments in a temp folder (no
   re-encode, near-zero CPU, full camera quality); on an event the segments are joined into the MP4. Needs a bundled
   ffmpeg (LGPL build). Fallback for webcams / no ffmpeg: JPEG frames in memory (~45 MB per counter at 720p, 15 fps).
2. **Zero-shot detector for M2.** YOLO-World (fast enough for the CPU / Intel GPU, but Ultralytics = AGPL-3.0, flagged)
   or OWLv2 (Apache-2.0, but about 1-3 s a frame on CPU, so only for the tray-count snapshots). Recommended: both
   behind `detectors/base.py`; YOLO-World for live, OWLv2 for tray counts; a trained RT-DETR (Apache-2.0) replaces
   both in M5.

## 6. M1 scope (first deliverable)

Counters setup page (pick overhead + face camera), polygon zone editor on the overhead picture, engine per counter
with person detection + tracking on both cameras, staff / customer label per person (zone, then staff face), Live
page with overlays, PERF line each minute. No jewellery detection yet (M2).

## 7. Training data and Kaggle (when it matters)

Nothing needs training for M1-M2 (pre-trained people / pose / faces, zero-shot jewellery). Training starts in M5 and
mostly needs **the shop's own labelled footage**: the public jewellery sets are product close-ups, and the theft
videos are general shoplifting. Plan:

* Detector (pieces, trays, hands, bags): pre-train on the Roboflow jewellery sets, fine-tune on shop frames.
  The PC's NVIDIA Quadro T2000 (4 GB) can train YOLO-n / RT-DETR-small at small batch sizes. Use Kaggle's free GPU
  (T4 / P100, 30 h a week) when a run would take more than a few hours here.
* Concealment model: Kaggle "Shoplifting dataset 2.0" + "Suspicious Activity Detection" + PoseLift skeletons on a
  Kaggle GPU notebook. Check each licence first: most are research-only, so a sold product can use them for
  experiments but must ship a model trained on our own data.
* Kaggle needs an API token from kaggle.com > Settings > API, saved as `%USERPROFILE%\.kaggle\kaggle.json`
  (never committed).
