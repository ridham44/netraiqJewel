// Live: every running counter, its overhead view (WHAT happens) and face view (WHO), with the people the engine sees and
// whether each is staff or customer. M1: people + roles; jewellery, trays and alarms are added in M2 / M3.
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import { ButtonLink } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Icon from "@/components/ui/Icon";
import LiveImg from "@/components/LiveImg";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { usePrefs } from "@/lib/prefs";
import { api, media } from "@/lib/data";
import { dur } from "@/lib/format";
import { type CounterInfo, counterStatus } from "@/pages/Counters";

export default function LivePage() {
  const { t } = usePrefs();
  const [list, setList] = useState<CounterInfo[] | null>(null);
  const load = useCallback(async () => { const r = await api<{ counters: CounterInfo[] }>("/api/counters"); if (r) setList(r.counters); }, []);
  useEffect(() => { load(); const i = setInterval(load, 2000); return () => clearInterval(i); }, [load]);
  const on = (list ?? []).filter((k) => k.enabled);
  const staff = on.reduce((a, k) => a + (k.live?.staff_now ?? 0), 0), cust = on.reduce((a, k) => a + (k.live?.customers_now ?? 0), 0);
  return (
    <div className="space-y-6">
      <PageHeader title={t("jgLive")} icon="activity" eyebrow={t("jgLiveEyebrow")} description={t("jgLiveDesc")}
        meta={<><MetaChip><Icon name="layers" size={13} />{on.filter((k) => k.running).length}/{on.length} {t("jgCountersOn")}</MetaChip>
          <MetaChip><Icon name="userCheck" size={13} />{staff} {t("jgStaffNow")}</MetaChip>
          <MetaChip><Icon name="users" size={13} />{cust} {t("jgCustomersNow")}</MetaChip></>} />
      {!list ? <Skeleton className="h-80" />
        : !on.length ? <div className="card"><EmptyState icon="layers" title={t("jgNoCountersOn")} description={t("jgNoCountersOnSub")}
          action={<ButtonLink href="#/counters" icon="plus" size="sm">{t("jgCounters")}</ButtonLink>} /></div>
        : on.map((k) => <CounterLive key={k.id} k={k} />)}
    </div>
  );
}

function CounterLive({ k }: { k: CounterInfo }) {
  const { t } = usePrefs();
  const st = counterStatus(k, t);
  const roles = (["overhead", "face"] as const).filter((r) => (r === "overhead" ? k.overhead : k.face));
  return (
    <Card className="overflow-hidden">
      <CardHeader title={k.name} icon="layers" description={k.live ? `${t("jgUp")} ${dur(k.live.uptime_s)} · ${k.live.memory_mb} MB` : undefined}
        actions={<><Badge tone={st.tone} dot pulse={st.tone === "good"}>{st.text}</Badge>
          {k.live?.staff_faces ? <Badge icon="userCheck">{t("jgStaffFaces").replace("{n}", String(k.live.staff_faces.enrolled))}</Badge>
            : k.live && <Badge tone="warn">{t("jgNoStaffFaces")}</Badge>}
          {!Object.keys(k.zones.overhead ?? {}).length && <ButtonLink href="#/counters" size="sm" variant="outline" icon="edit">{t("jgDrawZonesNow")}</ButtonLink>}</>} />
      <div className={`grid gap-4 px-5 pb-5 ${roles.length > 1 ? "xl:grid-cols-2" : ""}`}>
        {roles.map((r) => {
          const c = k.live?.cameras?.[r];
          const people = c?.people ?? [];
          return (
            <div key={r} className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Icon name={r === "overhead" ? "scan" : "camera"} size={15} />{t(r === "overhead" ? "jgOverhead" : "jgFaceCam")}
                <span className="font-normal text-muted">· {(r === "overhead" ? k.overhead : k.face)?.name}</span>
                {c && <span className="ml-auto text-xs font-normal text-muted">{t("jgCamFps").replace("{c}", String(c.camera_fps)).replace("{a}", String(c.ai_fps))}</span>}
              </div>
              <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
                {k.running && c ? <LiveImg src={media(`/ai/${k.id}/${r}/video`)} alt={`${k.name} ${r}`} className="absolute inset-0 h-full w-full object-contain" />
                  : <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-white/60">{c?.error ?? t("aiStarting")}</div>}
              </div>
              {c?.error && <p className="text-xs text-bad">{c.error}</p>}
              <div className="flex flex-wrap gap-1.5">
                {!people.length ? <span className="text-xs text-muted">{t("lvNobody")}</span> : people.map((p) => (
                  <Badge key={p.track} tone={p.role === "staff" ? "good" : "warn"} title={`${t("jgBy")}: ${t(`jgReason_${p.reason}` as any)}`}>
                    #{p.track} {p.role === "staff" ? t("jgStaff") : t("jgCustomer")}{p.name ? ` · ${p.name}` : ""} · {dur(p.seconds)}</Badge>))}
              </div>
            </div>);
        })}
      </div>
    </Card>
  );
}
