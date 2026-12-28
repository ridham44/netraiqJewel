// Device health for Setup: CPU use, memory, temperature (when Windows reports it), AI processes.
import { execFile } from "node:child_process";
import * as os from "node:os";
import { counters } from "./counters";
import { engines } from "./engine";

let last = os.cpus().map((c) => c.times), cpuPct = 0;
setInterval(() => {
  const now = os.cpus().map((c) => c.times);
  let idle = 0, total = 0;
  now.forEach((t, i) => {
    const p = last[i] ?? t;
    const tt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + (t.idle - p.idle);
    idle += t.idle - p.idle; total += tt;
  });
  cpuPct = total ? Math.round((100 * (total - idle)) / total) : 0;
  last = now;
}, 3000).unref();

let temp: { c: number | null; at: number } = { c: null, at: 0 };
function readTemp() {
  if (Date.now() - temp.at < 60_000) return;
  temp.at = Date.now();
  // ACPI thermal zone (tenths of Kelvin). Many PCs do not report it without administrator rights: then null.
  execFile("powershell.exe", ["-NoProfile", "-Command",
    "(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select -First 1).CurrentTemperature"],
  { windowsHide: true, timeout: 8000 }, (err, out) => {
    const v = Number(String(out).trim());
    temp.c = !err && v > 2000 ? Math.round((v / 10 - 273.15) * 10) / 10 : null;
  });
}

export function health() {
  readTemp();
  // one line per running counter: the overhead camera's analysed pictures / s and any camera error
  const ai = counters().filter((k) => engines.running(k.id)).map((k) => {
    const d = engines.states.get(k.id)?.d, cs = d?.cameras ?? {};
    const err = Object.values(cs).map((c: any) => c?.error).find(Boolean) ?? null;
    return { id: k.id, name: k.name, fps: cs.overhead?.ai_fps ?? null, error: err, memory_mb: d?.memory_mb ?? null };
  });
  return {
    cpu_pct: cpuPct, cpus: os.cpus().length, cpu_model: os.cpus()[0]?.model ?? "",
    mem_total_mb: Math.round(os.totalmem() / 2 ** 20), mem_free_mb: Math.round(os.freemem() / 2 ** 20),
    temp_c: temp.c, uptime_s: Math.round(os.uptime()), ai,
  };
}
