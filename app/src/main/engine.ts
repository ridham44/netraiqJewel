// The site engine: ONE Python process (engine/jewelguard.py) that analyses all the shop's AI cameras (counters.ts:
// aiCameras), restarted after a crash with backoff, restarted with new settings when cameras / zones change, stopped
// when no camera needs AI. Adapted from NetraIQ WorkPass desktop/src/main/engine.ts (one process per camera there).
// Also still pictures of the cameras the engine is not reading (Cameras page / zones), and the system notices
// (camera offline, AI restarted).
import { ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { type Cam, cams } from "./cameras";
import { SITE_ID, aiCameras, counters, siteHash, writeSite } from "./counters";
import { DigestClient } from "./digest";
import { closeOpenTrays, importEngineEvents, importTrays, resolveNotice, systemNotice } from "./events";
import { errText, fileLog, sleep } from "./log";
import { ENGINE, LOGS, MODELS, SLOTS, STAFF_DIR, pythonPath } from "./paths";

const log = fileLog("engine", path.join(LOGS, "app.log"));
export const ENGINE_TOKEN = randomBytes(18).toString("hex");
type Proc = { p: ChildProcess; port: number; hash: string; started: number };

const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const a = s.address() as net.AddressInfo; s.close(() => res(a.port)); });
  s.on("error", rej);
});

export async function killTree(p?: ChildProcess) {
  if (!p || p.exitCode !== null || p.signalCode !== null || !p.pid) return;
  const exited = new Promise<void>((r) => p.once("exit", () => r()));
  await new Promise<void>((r) => execFile("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true }, () => r()));
  await Promise.race([exited, sleep(5000)]);
}

/** GET from a running engine (JSON or bytes). */
export function engineGet(port: number, p: string, timeout = 5000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: p, headers: { "X-Engine-Token": ENGINE_TOKEN }, timeout }, (res) => {
      const ch: Buffer[] = [];
      res.on("data", (c) => ch.push(c));
      res.on("end", () => (res.statusCode === 200 ? resolve(Buffer.concat(ch)) : reject(new Error(`HTTP ${res.statusCode}`))));
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });
}

/** POST JSON to a running engine. */
export function enginePost(port: number, p: string, body: unknown, timeout = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: "127.0.0.1", port, path: p, method: "POST", timeout,
      headers: { "X-Engine-Token": ENGINE_TOKEN, "Content-Type": "application/json", "Content-Length": data.length } }, (res) => {
      const ch: Buffer[] = [];
      res.on("data", (c) => ch.push(c));
      res.on("end", () => {
        if (res.statusCode !== 200) { reject(new Error(`HTTP ${res.statusCode}`)); return; }
        try { resolve(JSON.parse(Buffer.concat(ch).toString("utf-8"))); } catch (e) { reject(e as Error); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(data);
  });
}

class EngineManager {
  proc: Proc | null = null;
  crash = { n: 0, next: 0 };
  snaps = new Map<string, { jpg: Buffer | null; t: number; err: string | null }>();
  private st: { t: number; d: any } | null = null;
  private clients = new Map<string, DigestClient>();
  private stopping = false;
  private applying: Promise<void> = Promise.resolve();

  start() {
    void this.loop(5_000, () => this.watchdog());
    void this.loop(5_000, () => this.snapshots());
    void this.loop(5_000, () => this.cameraWatch());
    void this.loop(3_000, () => { importEngineEvents(); importTrays(); });
    this.apply();
  }
  private async loop(ms: number, fn: () => Promise<void> | void) {
    await sleep(2000);
    while (!this.stopping) { try { await fn(); } catch (e) { log.warn(errText(e)); } await sleep(ms); }
  }

  get running() { const x = this.proc; return !!x && x.p.exitCode === null && x.p.signalCode === null; }
  get port() { return this.running ? this.proc!.port : null; }
  /** Is this camera analysed now (its pictures come from the engine)? */
  reads(camId: string) { return this.running && !!this.st?.d?.cameras?.[camId]; }
  busyCams(): Set<string> { return new Set(this.running ? aiCameras().map((x) => x.cam.id) : []); }

  /** Start / restart / stop the site engine to match the cameras and counters. */
  apply() {
    const run = async () => {
      if (this.stopping) return;
      const want = aiCameras().length > 0, hash = want ? siteHash() : "";
      if (this.proc && (!want || this.proc.hash !== hash)) await this.stop();
      if (want && !this.proc) {
        if (os.freemem() / 2 ** 20 < 700) { log.warn("not starting the camera AI: low memory"); return; }
        await this.startSite(hash);
      }
    };
    this.applying = this.applying.then(run, run).catch((e) => log.warn(`engine: ${errText(e)}`));
    return this.applying;
  }

  private async startSite(hash: string) {
    const dir = writeSite(), port = await freePort();
    closeOpenTrays();
    const out = fs.openSync(path.join(dir, "run.log"), "a");
    const p = spawn(pythonPath(), [path.join(ENGINE, "jewelguard.py")], {
      cwd: dir, stdio: ["ignore", out, out], windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONNOUSERSITE: "1", JG_HOME: dir, JG_MODELS: MODELS, STAFF_DIR,
        ENGINE_HOST: "127.0.0.1", ENGINE_PORT: String(port), ENGINE_TOKEN,
        YOLO_OFFLINE: "true", YOLO_AUTOINSTALL: "false", YOLO_CONFIG_DIR: path.join(SLOTS, "_ultralytics") },
    });
    fs.closeSync(out);
    p.on("error", (e) => log.warn(`camera AI: ${errText(e)}`));
    this.proc = { p, port, hash, started: Date.now() };
    log.info(`camera AI started: ${aiCameras().length} cameras (port ${port}, pid ${p.pid})`);
  }

  async stop() {
    const x = this.proc;
    this.proc = null;
    this.st = null;
    await killTree(x?.p);
    if (x) log.info("camera AI stopped");
  }

  private async watchdog() {
    const x = this.proc;
    if (x && !this.running) {
      if (this.crash.next > Date.now()) return;
      const wait = Math.min(300_000, 10_000 * 2 ** this.crash.n);
      log.warn(`camera AI stopped (exit ${x.p.exitCode}); restarting, next wait ${wait / 1000}s (see slots/${SITE_ID}/run.log)`);
      this.crash = { n: this.crash.n + 1, next: Date.now() + wait };
      this.proc = null;
      systemNotice(null, "engine_restarted", "Camera AI stopped and is being restarted",
        `The camera AI stopped unexpectedly (exit code ${x.p.exitCode}). Nothing was watched until it restarted. Details: slots\\${SITE_ID}\\run.log.`);
    } else if (this.running && this.crash.n && Date.now() - this.crash.next > 600_000) this.crash = { n: 0, next: 0 };
    if (!this.proc) await this.apply();
  }

  /** A camera that sends no pictures for 30 s gets one "Camera offline" notice, closed when it is back. */
  private camDown = new Map<string, { since: number; notice: string | null }>();
  private async cameraWatch() {
    const d = this.running ? await this.state() : null;
    const seen = new Set<string>();
    for (const [id, c] of Object.entries(d?.cameras ?? {}) as [string, any][]) {
      const down = this.camDown.get(id);
      seen.add(id);
      if (!c.ok && !c.ended) {
        if (!down) this.camDown.set(id, { since: Date.now(), notice: null });
        else if (!down.notice && Date.now() - down.since > 30_000) {
          const k = counters().find((x) => [x.overhead?.id, x.face?.id, ...x.views.map((v) => v.id)].includes(id));
          down.notice = systemNotice(k?.id ?? null, "camera_offline", `${c.name ?? id}: camera offline`,
            `${c.name ?? "The camera"} sends no pictures${c.error ? ` (${c.error})` : ""}.${k ? ` It watches ${k.name}.` : ""}`);
        }
      } else if (down) {
        if (down.notice) resolveNotice(down.notice, `Back at ${new Date().toLocaleTimeString("en-IN")}.`);
        this.camDown.delete(id);
      }
    }
    for (const id of [...this.camDown.keys()]) if (!seen.has(id)) this.camDown.delete(id);
  }

  /** The engine's live state (/api/state), at most 1 s old. */
  async state(): Promise<any | null> {
    const port = this.port;
    if (!port) return null;
    if (this.st && Date.now() - this.st.t < 1000) return this.st.d;
    try {
      const d = JSON.parse((await engineGet(port, "/api/state", 4000)).toString("utf-8"));
      this.st = { t: Date.now(), d };
      return d;
    } catch { return this.st?.d ?? null; }
  }
  /** Last state without waiting (health page). */
  lastState() { return this.running ? this.st?.d ?? null : null; }

  // ------------------------------------------------------------------ still pictures (Cameras page, zone drawing)
  private async snapshots() {
    const busy = this.busyCams();
    const list = cams().filter((c) => c.enabled && !busy.has(c.id));
    for (let i = 0; i < list.length; i += 3) await Promise.all(list.slice(i, i + 3).map((c) => this.snapOne(c)));
  }
  private async snapOne(c: Cam) {
    const s = this.snaps.get(c.id) ?? { jpg: null, t: 0, err: null };
    this.snaps.set(c.id, s);
    if (Date.now() - s.t < (s.jpg ? 5000 : 15000) && s.t) return;
    try {
      s.jpg = await grabPicture(c, this.clients);
      s.err = null;
    } catch (e) { s.err = errText(e, 120); }
    s.t = Date.now();
  }

  async stopAll() {
    this.stopping = true;
    await this.applying.catch(() => undefined);
    await this.stop();
  }
}
export const engines = new EngineManager();

/** One picture of a camera: its snapshot address (NVR / camera, Digest login), else one frame of its RTSP stream. */
export async function grabPicture(c: Cam, clients?: Map<string, DigestClient>): Promise<Buffer> {
  const s = c.src;
  if (s.snapshot_url) {
    let cl = clients?.get(c.id);
    if (!cl || !cl.same(s.username ?? "", s.password ?? "")) { cl = new DigestClient(s.username ?? "", s.password ?? ""); clients?.set(c.id, cl); }
    return cl.fetch(s.snapshot_url.replace("{password}", encodeURIComponent(s.password ?? "")), 8000);
  }
  if (s.rtsp_url) return grabFrame(s.rtsp_url.replace("{password}", encodeURIComponent(s.password ?? "")));
  if (s.webcam !== null) return grabFrame(String(s.webcam));
  throw new Error("no picture source");
}

/** One JPEG from a stream / webcam with the bundled Python + OpenCV (engine/grab.py): no ffmpeg needed. */
export function grabFrame(url: string, timeoutMs = 15000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(pythonPath(), [path.join(ENGINE, "grab.py"), url], { encoding: "buffer", timeout: timeoutMs, maxBuffer: 20 << 20, windowsHide: true,
      env: { ...process.env, PYTHONNOUSERSITE: "1" } }, (err, out, errOut) => {
      if (out?.length && out[0] === 0xff) resolve(out);
      else reject(new Error(String(errOut || err?.message || "no picture").trim().split("\n").pop()));
    });
  });
}
