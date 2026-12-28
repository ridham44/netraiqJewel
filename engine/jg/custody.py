"""Chain of custody with shop tags: account for every piece (design section 3), and never alarm on a customer's own
jewellery.

Shop pieces carry a price / stock tag (a small label on a string). A customer's own jewellery has none. So:

  owner = shop   the piece came out of a tray, or a shop tag was seen on it (votes, a tag is small)
  owner = own    first seen WORN by a customer (on the body, not in a tray or a hand over the counter) with no tag,
                 before that customer had touched any shop piece; or seen clearly untagged before the tray came out
  owner = unknown  anything else (judged on the tray count only)

Rules (on top of design section 2):
  * a customer takes off their own ring, tries a shop ring, puts the shop ring back, puts their own back on:
    NO alarm (the tray returns with as many TAGGED pieces as it went out with; the own ring never alarms)
  * a tray comes back with fewer pieces                                   -> ALARM tray_short
  * a tray comes back with as many pieces but fewer TAGGED ones (a customer's own / fake piece put back in place of
    a shop piece)                                                          -> ALARM tray_swap
  * a shop piece's tag disappears while a customer holds or wears it      -> WARNING tag_removed
  * a customer leaves the counter with a shop piece, no bill               -> ALARM left_with_customer
  * staff never raise anything; own pieces never raise anything

Input comes from the detector + trackers (M2): tray counts (all pieces and tagged ones) when a tray goes out and comes
back, and per-picture piece observations (where the piece is, who holds it, whether a tag is seen). Output: events
for the rules engine / evidence writer (level, rule, title, detail, timeline, person).
"""
from __future__ import annotations

from dataclasses import dataclass, field

SHOP, OWN, UNKNOWN = "shop", "own", "unknown"
# where a piece is seen
TRAY, HAND, WORN, CASE, BILLING, COUNTER = "tray", "hand", "worn", "case", "billing", "counter"


@dataclass
class Piece:
    pid: str
    kind: str = "piece"
    owner: str = UNKNOWN
    first_place: str | None = None
    tag_yes: int = 0             # pictures with the tag clearly seen
    tag_no: int = 0              # pictures where the piece was clear but no tag was seen
    tag_was_seen: bool = False
    holder: str | None = None    # person id holding / wearing it now
    holder_role: str | None = None
    place: str | None = None
    warned_tag: bool = False
    history: list = field(default_factory=list)


@dataclass
class TraySession:
    tray: str
    out_ts: float
    out_total: int
    out_tagged: int


class CustodyBook:
    def __init__(self, tag_votes=2, untag_votes=4, counter="counter"):
        self.tag_votes, self.untag_votes, self.counter = tag_votes, untag_votes, counter
        self.pieces: dict[str, Piece] = {}
        self.trays: dict[str, TraySession] = {}
        self.touched_shop: set[str] = set()      # customers who have held a shop piece
        self.bills: list[float] = []
        self.timeline: list[tuple[float, str]] = []

    # ------------------------------------------------------------------ trays
    def tray_out(self, tray, ts, total, tagged):
        self.trays[tray] = TraySession(tray, ts, total, tagged)
        self._note(ts, f"Tray {tray} out: {total} pieces ({tagged} with a shop tag)")
        return []

    def tray_back(self, tray, ts, total, tagged):
        s = self.trays.pop(tray, None)
        self._note(ts, f"Tray {tray} back: {total} pieces ({tagged} with a shop tag)")
        if s is None:
            return []
        if total < s.out_total:
            return [self._event("alarm", "tray_short", f"Tray {tray} came back with {total} of {s.out_total} pieces",
                                f"{s.out_total - total} piece(s) missing.", ts)]
        if tagged < s.out_tagged:
            return [self._event("alarm", "tray_swap", f"Tray {tray}: {s.out_tagged - tagged} shop piece(s) replaced",
                                f"The tray came back with {total} pieces, but only {tagged} carry a shop tag (it went out with "
                                f"{s.out_tagged}). An untagged piece may have been put back in place of a shop piece.", ts)]
        return []

    # ------------------------------------------------------------------ pieces
    def observe(self, pid, ts, place, tag_seen=None, holder=None, holder_role=None, kind="piece"):
        """One picture of a piece. place: tray | hand | worn | case | billing | counter. tag_seen: True (tag seen),
        False (piece clear, no tag), None (cannot tell). holder: person id when in a hand or worn."""
        p = self.pieces.get(pid)
        if p is None:
            p = self.pieces[pid] = Piece(pid, kind, first_place=place)
            if place == TRAY:
                p.owner = SHOP                      # it came out of a tray: the shop's
        out = []
        if tag_seen is True:
            p.tag_yes += 1
            if p.tag_yes >= self.tag_votes:
                p.tag_was_seen = True
                if p.owner != SHOP:
                    p.owner = SHOP
        elif tag_seen is False:
            p.tag_no += 1
        # own jewellery: first seen worn by a customer who had not touched a shop piece, and clearly without a tag
        if (p.owner == UNKNOWN and p.first_place == WORN and holder_role == "customer" and holder not in self.touched_shop
                and not p.tag_was_seen and p.tag_no >= self.untag_votes):
            p.owner = OWN
            self._note(ts, f"{p.kind} {pid} on customer {holder}: no shop tag, the customer's own")
        p.place, p.holder, p.holder_role = place, holder, holder_role
        p.history.append((ts, place, holder, tag_seen))
        if p.owner == SHOP and holder_role == "customer" and holder is not None:
            if holder not in self.touched_shop:
                self.touched_shop.add(holder)
                self._note(ts, f"Customer {holder} holding shop {p.kind} {pid}")
            # the tag was there and is now clearly gone, while a customer has the piece
            recent = [h for h in p.history[-self.untag_votes:] if h[2] == holder]
            if (p.tag_was_seen and not p.warned_tag and len(recent) >= self.untag_votes
                    and all(h[3] is False for h in recent)):
                p.warned_tag = True
                out.append(self._event("warning", "tag_removed", f"Shop tag gone from a {p.kind} in a customer's hand",
                                       f"{p.kind} {pid} had a shop tag; customer {holder} holds it and the tag is not seen any more.", ts,
                                       person=holder))
        return out

    def bill(self, ts):
        self.bills.append(ts)
        self._note(ts, "Bill made")
        return []

    def person_left(self, person, role, ts, bill_window_s=300):
        """A person left the counter. A customer leaving with a shop piece (held or worn) and no bill -> ALARM."""
        if role != "customer":
            return []
        mine = [p for p in self.pieces.values() if p.holder == person and p.place in (HAND, WORN) and p.owner == SHOP]
        billed = any(abs(b - ts) <= bill_window_s for b in self.bills)
        out = []
        for p in mine:
            if billed:
                p.place = BILLING
                continue
            out.append(self._event("alarm", "left_with_customer", f"{p.kind.capitalize()} left the counter with customer {person}, no bill",
                                   f"Shop {p.kind} {p.pid} was {'worn' if p.place == WORN else 'held'} by customer {person} when they left.",
                                   ts, person=person))
        return out

    # ------------------------------------------------------------------ helpers
    def owner_of(self, pid):
        p = self.pieces.get(pid)
        return p.owner if p else None

    def _note(self, ts, text):
        self.timeline.append((ts, text))
        del self.timeline[:-200]

    def _event(self, level, rule, title, detail, ts, person=None):
        return {"level": level, "rule": rule, "title": title, "detail": detail, "ts": ts, "person": person,
                "timeline": [{"ts": t, "text": x} for t, x in self.timeline[-12:]]}
