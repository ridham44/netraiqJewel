// NetraIQ JewelGuard (adapted from NetraIQ WorkPass desktop/src/main/index.ts): one double-click starts the backend (this
// process), the counter engines (Python, one per counter)
// and the window. Closing the window stops everything (or keeps running in the tray, if set in Setup).
import { BrowserWindow, Menu, Tray, app, ipcMain, nativeImage, powerSaveBlocker, session, shell } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { handle, lockAtStart, writeStaffIndex } from "./api";
import { db, getSettings, openDb, closeDb } from "./db";
import { engines } from "./engine";
import { errText, fileLog } from "./log";
import { MEDIA_TOKEN, startMedia, stopLives } from "./media";
import { APP_DIR, EVENTS_DIR, LOGS, SLOTS } from "./paths";

const log = fileLog("app", path.join(LOGS, "app.log"));
process.on("uncaughtException", (e) => log.error(`unexpected: ${e?.stack ?? e}`));    // logged, no error box in front of the shop
let win: BrowserWindow | null = null, tray: Tray | null = null, quitting = false;

const primary = app.requestSingleInstanceLock();      // a second launch only brings the open window to front
if (!primary) app.quit();
// the development self-test paints offscreen; software drawing avoids GPU hangs there
if (!app.isPackaged && process.env.JG_SELFTEST) app.disableHardwareAcceleration();
app.on("second-instance", () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } });

const icon = () => nativeImage.createFromPath(path.join(app.isPackaged ? process.resourcesPath : path.join(APP_DIR, "build"), "icon.png"));

function createWindow(port: number) {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 650, title: "NetraIQ Jewel", icon: icon(), show: false,
    autoHideMenuBar: true, backgroundColor: "#f6f4fa",
    webPreferences: { preload: path.join(__dirname, "..", "preload", "index.js"), contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, spellcheck: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(null);
  win.webContents.on("will-navigate", (e, url) => {                                    // never leave the app's own page
    if (url.split("#")[0] !== win?.webContents.getURL().split("#")[0]) e.preventDefault();   // (the Refresh button loads it again)
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const page = !app.isPackaged ? process.env.JG_PAGE : undefined;           // development: open on this page
  win.loadFile(path.join(APP_DIR, "dist", "renderer", "index.html"), { query: { mp: String(port), mk: MEDIA_TOKEN }, ...(page ? { hash: `/${page}` } : {}) });
  win.once("ready-to-show", () => win?.show());
  setTimeout(() => { if (win && !win.isVisible()) win.show(); }, 4000);              // never stay invisible
  win.webContents.on("did-fail-load", (_e, code, desc, url) => log.error(`page did not load: ${code} ${desc} ${url}`));
  win.webContents.on("console-message", (e) => { if ((e as any).level === "error") log.warn(`page: ${(e as any).message}`); });
  win.webContents.on("render-process-gone", (_e, d) => log.error(`page crashed: ${d.reason}`));
  // development self-test: JG_SELFTEST=<folder> saves a picture of each page there (never in the installed app)
  const shots = !app.isPackaged ? process.env.JG_SELFTEST : undefined;
  if (shots) win.webContents.once("did-finish-load", () => void selfTest(shots, port).catch((e) => log.error(`self-test failed: ${errText(e)}`)));
  win.on("close", (e) => {
    if (!quitting && getSettings().keep_in_tray) { e.preventDefault(); win?.hide(); }
  });
  win.on("closed", () => { win = null; });
}

/** Development only: renders each page in a hidden offscreen window (paints even when covered) and saves a PNG. */
async function selfTest(dir: string, port: number) {
  fs.mkdirSync(dir, { recursive: true });
  const W = Number(process.env.JG_SELFTEST_W ?? 1500), H = Number(process.env.JG_SELFTEST_H ?? 1000), zoom = Number(process.env.JG_SELFTEST_ZOOM ?? 1);
  const w = new BrowserWindow({ width: W, height: H, show: false, enableLargerThanScreen: true, useContentSize: true, webPreferences: { offscreen: true, zoomFactor: zoom,
    preload: path.join(__dirname, "..", "preload", "index.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  w.setContentSize(W, H);
  await w.loadFile(path.join(APP_DIR, "dist", "renderer", "index.html"), { query: { mp: String(port), mk: MEDIA_TOKEN } });
  const wait = Number(process.env.JG_SELFTEST_WAIT ?? 6000);
  for (const p of (process.env.JG_SELFTEST_PAGES ?? "live,counters,staff,setup").split(",")) {
    await w.webContents.executeJavaScript(`location.hash = "/${p}"`);
    await new Promise((r) => setTimeout(r, wait));
    fs.writeFileSync(path.join(dir, `${p.replace(/\//g, "_")}.png`), (await w.webContents.capturePage()).toPNG());
  }
  w.destroy();
  log.info(`self-test pictures saved in ${dir}`);
}

function setupTray() {
  tray = new Tray(icon().resize({ width: 16, height: 16 }));
  tray.setToolTip("NetraIQ Jewel: cameras are being analysed");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open NetraIQ Jewel", click: () => { win?.show(); win?.focus(); } },
    { type: "separator" },
    { label: "Quit (stop the camera AI)", click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on("double-click", () => { win?.show(); win?.focus(); });
}

/** Every hour: clips older than the retention setting are deleted unless kept (design section 9; clips come from M2),
 * and the engines' own logs older than 14 days. */
function housekeeping() {
  try {
    const s = getSettings();
    const cut = Date.now() / 1000 - s.retention_days * 86400;
    const old = db.prepare("select id, file from clips where keep = 0 and start_ts < ?").all(cut) as { id: string; file: string }[];
    for (const c of old) {
      const f = path.resolve(EVENTS_DIR, c.file);
      if (f.startsWith(path.resolve(EVENTS_DIR) + path.sep)) fs.rmSync(f, { force: true });
      db.prepare("delete from clips where id = ?").run(c.id);
    }
    if (old.length) log.info(`housekeeping: ${old.length} old clips deleted`);
    for (const t of db.prepare("select id, out_photo, back_photo from trays where out_at < ?").all(cut) as any[]) {
      for (const p of [t.out_photo, t.back_photo]) if (p) fs.rmSync(path.join(EVENTS_DIR, "trays", path.basename(p)), { force: true });
      db.prepare("delete from trays where id = ?").run(t.id);
    }
    const logCut = Date.now() - 14 * 86_400_000;
    for (const id of fs.readdirSync(SLOTS)) {
      const dir = path.join(SLOTS, id, "logs");
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).mtimeMs < logCut) fs.rmSync(p, { force: true }); }
    }
  } catch (e) { log.warn(`housekeeping: ${errText(e)}`); }
}

async function shutdown() {
  log.info("stopping: camera AI and live views");
  stopLives();
  await engines.stopAll();
  closeDb();
}

app.whenReady().then(async () => {
  if (!primary) return;
  // no remote content: every request from the window must be the app's own files or the local picture server
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
    const ok = d.url.startsWith("file://") || d.url.startsWith("devtools://") || d.url.startsWith("data:") || d.url.startsWith("blob:")
      || /^http:\/\/127\.0\.0\.1:\d+\//.test(d.url);
    cb({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  openDb();
  lockAtStart();
  writeStaffIndex();
  ipcMain.handle("api", (_e, method: string, url: string, body: unknown) => handle(String(method), String(url), body));
  ipcMain.handle("open-folder", (_e, which: string) => { if (which === "logs") void shell.openPath(LOGS); });
  const port = await startMedia();
  engines.start();
  powerSaveBlocker.start("prevent-app-suspension");       // a PC that goes to sleep watches nothing (the screen may still switch off)
  createWindow(port);
  setupTray();
  housekeeping();
  setInterval(housekeeping, 3600_000).unref();
  log.info(`NetraIQ JewelGuard ${app.getVersion()} started (pictures on 127.0.0.1:${port})`);
});

app.on("window-all-closed", () => { if (!quitting && !getSettings().keep_in_tray) { quitting = true; app.quit(); } });
let stopped = false;
app.on("before-quit", (e) => {
  quitting = true;
  if (stopped) return;
  e.preventDefault();
  shutdown().catch((err) => log.error(`stopping: ${errText(err)}`)).finally(() => { stopped = true; app.exit(0); });   // everything is stopped: a second quit() could hang
});
