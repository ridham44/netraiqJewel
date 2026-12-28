// The counter engines: one Python process (engine/jewelguard.py) per enabled counter, up to max_counters, restarted after
// a crash with backoff, stopped when the counter is switched off. Adapted from NetraIQ WorkPass desktop/src/main/engine.ts
// (one process per camera there). Also still pictures of the cameras that no engine is reading (Cameras page / zones).
import { ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { type Cam, cams } from "./cameras";
import { type Counter, counters, slotHash, writeSlot } from "./counters";
import { counterCap } from "./db";
import { DigestClient } from "./digest";
import { importEngineEvents, resolveNotice, systemNotice } from "./events";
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

const wanted = (): Counter[] => counters().filter((k) => k.enabled && k.ready).slice(0, counterCap());

class EngineManager {
  procs = new Map<string, Proc>();
  crashes = new Map<string, { n: number; next: number }>();
  snaps = new Map<string, { jpg: Buffer | null; t: number; err: string | null }>();
  states = new Map<string, { t: number; d: any }>();
  private clients = new Map<string, DigestClient>();
  private stopping = false;
  private applying: Promise<void> = Promise.resolve();

  start() {
    void this.loop(5_000, () => this.watchdog());
    void this.loop(5_000, () => this.snapshots());
    void this.loop(5_000, () => this.cameraWatch());
    void this.loop(3_000, () => importEngineEvents());
    this.apply();
  }
  private async loop(ms: number, fn: () => Promise<void> | void) {
    await sleep(2000);
    while (!this.stopping) { try { await fn(); } catch (e) { log.warn(errText(e)); } await sleep(ms); }
  }

  running(id: string) { const x = this.procs.get(id); return !!x && x.p.exitCode === null && x.p.signalCode === null; }
  portOf(id: string) { return this.running(id) ? this.procs.get(id)!.port : null; }
  /** Cameras an engine is reading now (their pictures come from the engine, not from snapshots). */
  busyCams(): Set<string> {
    const s = new Set<string>();
    for (const k of counters()) if (this.running(k.id)) { if (k.overhead) s.add(k.overhead.id); if (k.face) s.add(k.face.id); }
    return s;
  }

  /** Start / stop / restart engines to match the counters. One change at a time. */
  apply() {
    const run = async () => {
      if (this.stopping) return;
      const want = wanted();
      const hashes = new Map(want.map((k) => [k.id, slotHash(k)]));
      for (const [id, x] of [...this.procs]) if (hashes.get(id) !== x.hash) await this.stop(id);
      for (const k of want) {
        if (this.procs.has(k.id)) continue;
        if (os.freemem() / 2 ** 20 < 700) { log.warn(`not starting counter ${k.name}: low memory`); continue; }
        await this.startOne(k, hashes.get(k.id)!);
        await sleep(2000);
      }
    };
    this.applying = this.applying.then(run, run).catch((e) => log.warn(`engines: ${errText(e)}`));
    return this.applying;
  }

  private async startOne(k: Counter, hash: string) {
    const dir = writeSlot(k), port = await freePort();
    const out = fs.openSync(path.join(dir, "run.log"), "a");
    const p = spawn(pythonPath(), [path.join(ENGINE, "jewelguard.py")], {
      cwd: dir, stdio: ["ignore", out, out], windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONNOUSERSITE: "1", JG_HOME: dir, JG_MODELS: MODELS, STAFF_DIR,
        ENGINE_HOST: "127.0.0.1", ENGINE_PORT: String(port), ENGINE_TOKEN,
        YOLO_OFFLINE: "true", YOLO_AUTOINSTALL: "false", YOLO_CONFIG_DIR: path.join(SLOTS, "_ultralytics") },
    });
    fs.closeSync(out);
    p.on("error", (e) => log.warn(`${k.name}: ${errText(e)}`));
    this.procs.set(k.id, { p, port, hash, started: Date.now() });
    log.info(`counter engine started: ${k.name} (port ${port}, pid ${p.pid})`);
  }

  async stop(id: string) {
    const x = this.procs.get(id);
    this.procs.delete(id);
    this.states.delete(id);
    await killTree(x?.p);
    if (x) log.info(`counter engine stopped: ${id}`);
  }

  private async watchdog() {
    for (const [id, x] of [...this.procs]) {
      const cr = this.crashes.get(id) ?? { n: 0, next: 0 };
      if (this.running(id)) { if (cr.n && Date.now() - cr.next > 600_000) this.crashes.delete(id); continue; }
      if (cr.next > Date.now()) continue;
      const wait = Math.min(300_000, 10_000 * 2 ** cr.n);
      log.warn(`counter engine ${id} stopped (exit ${x.p.exitCode}); restarting, next wait ${wait / 1000}s (see slots/${id}/run.log)`);
      this.crashes.set(id, { n: cr.n + 1, next: Date.now() + wait });
      this.procs.delete(id);
      const k = counters().find((c) => c.id === id);
      if (k) systemNotice(id, "engine_restarted", `${k.name}: AI stopped and is being restarted`,
        `The counter's AI stopped unexpectedly (exit code ${x.p.exitCode}). Nothing was watched until it restarted. Details: slots\\${id}\\run.log.`);
    }
    if (this.procs.size < wanted().length) await this.apply();
  }

  /** A camera of a running counter that sends no pictures for 30 s gets one "Camera offline" notice, closed when it is back. */
  private camDown = new Map<string, { since: number; notice: string | null }>();
  private async cameraWatch() {
    const seen = new Set<string>();
    for (const k of counters()) {
      if (!this.running(k.id)) continue;
      const d = await this.state(k.id);
      if (!d?.cameras) continue;
      for (const [role, c] of Object.entries(d.cameras) as [string, any][]) {
        const key = `${k.id}:${role}`, down = this.camDown.get(key);
        seen.add(key);
        if (!c.ok && !c.ended) {
          if (!down) this.camDown.set(key, { since: Date.now(), notice: null });
          else if (!down.notice && Date.now() - down.since > 30_000) {
            const cam = role === "overhead" ? k.overhead : k.face;
            down.notice = systemNotice(k.id, "camera_offline", `${k.name}: ${role === "overhead" ? "overhead" : "face"} camera offline`,
              `${cam?.name ?? "The camera"} sends no pictures${c.error ? ` (${c.error})` : ""}.`);
          }
        } else if (down) {
          if (down.notice) resolveNotice(down.notice, `Back at ${new Date().toLocaleTimeString("en-IN")}.`);
          this.camDown.delete(key);
        }
      }
    }
    for (const key of [...this.camDown.keys()]) if (!seen.has(key)) this.camDown.delete(key);   // counter stopped: forget
  }

  /** The engine's live state (/api/state), at most 1 s old. */
  async state(id: string): Promise<any | null> {
    const port = this.portOf(id);
    if (!port) return null;
    const c = this.states.get(id);
    if (c && Date.now() - c.t < 1000) return c.d;
    try {
      const d = JSON.parse((await engineGet(port, "/api/state", 4000)).toString("utf-8"));
      this.states.set(id, { t: Date.now(), d });
      return d;
    } catch { return c?.d ?? null; }
  }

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
    for (const id of [...this.procs.keys()]) await this.stop(id);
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
