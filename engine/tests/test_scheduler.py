"""The scheduler with made-up cameras and a made-up clock: targets are kept when there is time, shares when there is not."""
import threading
from types import SimpleNamespace

import jg.site as S


def run(monkeypatch, targets, seconds_each, total=20.0):
    clock = [1_000_000.0]
    monkeypatch.setattr(S.time, "time", lambda: clock[0])
    site = S.Site.__new__(S.Site)
    site.slock, site.idle_check, site._view = threading.Lock(), 1.0, lambda *a: None
    site.cams = {str(i): SimpleNamespace(cam=SimpleNamespace(frame=1, seq=0), busy=False, done_seq=-1, next_due=0.0, last_infer=0.0, idle=False,
                                         target_fps=f, quiet=lambda *a: False, n=0) for i, f in enumerate(targets)}
    end = clock[0] + total
    while clock[0] < end:
        for c in site.cams.values():
            c.cam.seq = int(clock[0] * 25)
        job = site.next_job()
        if job is None:
            clock[0] += 0.005
            continue
        cs, _, seq = job
        t = clock[0]
        clock[0] += seconds_each
        site.done(cs, seq, t)
        cs.n += 1
    return [c.n / total for c in site.cams.values()]


def test_spare_time_keeps_to_the_targets(monkeypatch):
    for got, want in zip(run(monkeypatch, [8, 4, 3], 0.02), [8, 4, 3]):
        assert abs(got - want) < 0.4


def test_overload_keeps_the_proportions(monkeypatch):
    a, b, c = run(monkeypatch, [8, 4, 3], 0.2)
    assert abs(a + b + c - 5) < 0.3 and 1.6 < a / b < 2.4 and 2.1 < a / c < 3.3
