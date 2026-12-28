// Where NetraIQ JewelGuard keeps things (adapted from NetraIQ WorkPass desktop/src/main/paths.ts).
//   data (per Windows user): %APPDATA%\NetraIQ JewelGuard\  jewelguard.db, photos\staff, events\ (clips + photos), slots\ (one
//                            folder per counter engine), logs\   (separate from WorkPass's "NetraIQ Offline" folder)
//   program (read-only):     resources\engine\ (Python engine + models\), resources\python\ (bundled Python)
// In development the engine is <repo>/engine and Python is JG_PYTHON, else <repo>/engine/.venv.
import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

export const APP_DIR = path.resolve(__dirname, "..", "..");               // app/ (dist/main/index.js -> ../..)
export const RES = app.isPackaged ? process.resourcesPath : APP_DIR;
export const ENGINE = app.isPackaged ? path.join(RES, "engine") : path.resolve(APP_DIR, "..", "engine");
export const MODELS = path.join(ENGINE, "models");

// development only: JG_DATA=<folder> keeps test data out of the real data folder (ignored in the installed app)
if (!app.isPackaged && process.env.JG_DATA) app.setPath("userData", path.resolve(process.env.JG_DATA));
export const DATA = app.getPath("userData");                               // %APPDATA%\NetraIQ JewelGuard
export const DB_FILE = path.join(DATA, "jewelguard.db");
export const PHOTOS = path.join(DATA, "photos");
export const STAFF_DIR = path.join(PHOTOS, "staff");                       // staff photos + index.json (read by the engines)
export const EVENTS_DIR = path.join(DATA, "events");                       // alarm / warning clips and photos (M2+)
export const SLOTS = path.join(DATA, "slots");
export const LOGS = path.join(DATA, "logs");
for (const d of [DATA, PHOTOS, STAFF_DIR, EVENTS_DIR, SLOTS, LOGS]) fs.mkdirSync(d, { recursive: true });

export function pythonPath(): string {
  const cands = [
    path.join(RES, "python", "python.exe"),
    process.env.JG_PYTHON ?? "",
    path.join(ENGINE, ".venv", "Scripts", "python.exe"),
  ];
  return cands.find((p) => p && fs.existsSync(p)) ?? "python";
}
