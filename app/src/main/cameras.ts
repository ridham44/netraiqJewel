// Cameras and NVR hubs from SQLite and how to reach each one. Copied from NetraIQ WorkPass desktop/src/main/cameras.ts
// (netraiqv3 workpass-pi 8368f6e) without its per-camera AI folder: JewelGuard runs one engine per counter (counters.ts).
import { safeStorage } from "electron";
import { db } from "./db";

// ------------------------------------------------------------------ passwords: Windows DPAPI (Electron safeStorage)
export const encrypt = (s: string): Buffer | null => (s ? safeStorage.encryptString(s) : null);
export function decrypt(b: Buffer | null | undefined): string | null {
  if (!b) return null;
  try { return safeStorage.decryptString(b); } catch { return null; }      // e.g. restored on another PC / Windows user
}

export type Hub = { id: string; name: string; brand: "dahua" | "hikvision" | "generic"; host: string; https: number; http_port: number;
  rtsp_port: number; username: string; password_enc: Buffer | null; channels: number; rtsp_template: string | null; snapshot_template: string | null };
export type CamRow = { id: string; name: string; kind: "nvr" | "ip" | "webcam"; hub_id: string | null; channel: number | null;
  source: string; secret_enc: Buffer | null; enabled: number; ai_on: number; sort: number; hint: string | null; settings: string };
export type Source = { rtsp_url: string | null; snapshot_url: string | null; username: string | null; password: string | null; webcam: number | string | null };
export type Cam = Omit<CamRow, "source" | "settings" | "secret_enc"> & { src: Source; settings: Record<string, any>; canAi: boolean };

const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));

export function hubChannelSource(h: Hub, ch: number): Source {
  const scheme = h.https ? "https" : "http";
  const port = h.http_port, rp = h.rtsp_port, user = encodeURIComponent(h.username);
  const base = `${scheme}://${h.host}${(h.https && port === 443) || (!h.https && port === 80) ? "" : `:${port}`}`;
  let rtsp: string | null, snap: string | null;
  if (h.brand === "hikvision") {
    rtsp = `rtsp://${user}:{password}@${h.host}:${rp}/Streaming/Channels/${ch}02`;
    snap = `${base}/ISAPI/Streaming/channels/${ch}01/picture`;
  } else if (h.brand === "dahua") {
    rtsp = `rtsp://${user}:{password}@${h.host}:${rp}/cam/realmonitor?channel=${ch}&subtype=1`;
    snap = `${base}/cgi-bin/snapshot.cgi?channel=${ch}`;
  } else {
    const v = { channel: ch, user, host: h.host, port, rtsp_port: rp, scheme };
    rtsp = h.rtsp_template ? fill(h.rtsp_template, v) : null;
    snap = h.snapshot_template ? fill(h.snapshot_template, v) : null;
  }
  return { rtsp_url: rtsp, snapshot_url: snap, username: h.username, password: decrypt(h.password_enc), webcam: null };
}

export const hubs = () => db.prepare("select * from hubs order by created_at").all() as Hub[];

export function cams(): Cam[] {
  const hs = new Map(hubs().map((h) => [h.id, h]));
  return (db.prepare("select * from cameras order by sort, created_at, id").all() as CamRow[]).map((c) => {
    const s = JSON.parse(c.source || "{}"), hub = c.hub_id ? hs.get(c.hub_id) : undefined;
    const src: Source = c.kind === "nvr" && hub && c.channel ? hubChannelSource(hub, c.channel)
      : c.kind === "webcam" ? { rtsp_url: null, snapshot_url: null, username: null, password: null, webcam: s.index ?? 0 }
      : { rtsp_url: s.rtsp_url || null, snapshot_url: s.snapshot_url || null, username: s.username || null, password: decrypt(c.secret_enc), webcam: null };
    const { source: _s, secret_enc: _e, settings, ...rest } = c;
    return { ...rest, src, settings: JSON.parse(settings || "{}"), canAi: !!(src.rtsp_url || src.webcam !== null) };
  });
}

