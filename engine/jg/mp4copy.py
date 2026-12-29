"""Writes H.264 camera packets into an MP4 without touching the picture: evidence exactly as the camera sent it.

(OpenCV's own raw writer leaves the packets in the camera's start-code format, which players cannot read in an MP4.)
Pictures must be in display order (no B-frames; security cameras send none; recorder.py checks).
"""
from __future__ import annotations

import os
import struct
from pathlib import Path

SLICE_TYPES = (1, 5)


def nals(data: bytes):
    """The units of a start-code (Annex B) packet."""
    i, out = data.find(b"\0\0\1"), []
    while i >= 0:
        j = data.find(b"\0\0\1", i + 3)
        unit = data[i + 3:j if j >= 0 else len(data)]
        unit = unit.rstrip(b"\0") if j >= 0 else unit
        if unit:
            out.append(unit)
        i = j
    return out


def _box(kind: bytes, *parts: bytes) -> bytes:
    body = b"".join(parts)
    return struct.pack(">I4s", 8 + len(body), kind) + body


def _full(kind, version_flags, *parts):
    return _box(kind, struct.pack(">I", version_flags), *parts)


def write(dest: Path, head: bytes, packets: list[tuple[bytes, bool]], fps: float, size: tuple[int, int]) -> int:
    """packets: [(bytes, key frame?)], the first one a key frame. Returns the pictures written."""
    sps = next((n for src in (head, *(p for p, k in packets if k)) for n in nals(src) if n[0] & 31 == 7), None)
    pps = next((n for src in (head, *(p for p, k in packets if k)) for n in nals(src) if n[0] & 31 == 8), None)
    if sps is None or pps is None:
        raise ValueError("no picture parameters in the camera's video")
    part = dest.with_name(dest.stem + ".part.mp4")
    sizes, keys = [], []
    try:
        with open(part, "wb") as f:
            f.write(_box(b"ftyp", b"isom", struct.pack(">I", 512), b"isomiso2avc1mp41"))
            at = f.tell()
            f.write(struct.pack(">I4sQ", 1, b"mdat", 0))
            for data, key in packets:
                units = [n for n in nals(data) if n[0] & 31 != 9]                   # 9 = access unit delimiter
                if not any(n[0] & 31 in SLICE_TYPES for n in units):
                    continue
                s = b"".join(struct.pack(">I", len(n)) + n for n in units)
                f.write(s)
                sizes.append(len(s))
                if key:
                    keys.append(len(sizes))
            end = f.tell()
            n, scale = len(sizes), 90000
            step = max(1, round(scale / fps))
            w, h = size
            matrix = struct.pack(">9I", 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
            avcc = _box(b"avcC", bytes((1, sps[1], sps[2], sps[3], 0xFF, 0xE1)), struct.pack(">H", len(sps)), sps, b"\1", struct.pack(">H", len(pps)), pps)
            entry = _box(b"avc1", b"\0" * 6, struct.pack(">H", 1), b"\0" * 16, struct.pack(">HHIIIH", w, h, 0x480000, 0x480000, 0, 1), b"\0" * 32,
                         struct.pack(">Hh", 24, -1), avcc)
            stbl = _box(b"stbl", _full(b"stsd", 0, struct.pack(">I", 1), entry), _full(b"stts", 0, struct.pack(">III", 1, n, step)),
                        _full(b"stss", 0, struct.pack(f">I{len(keys)}I", len(keys), *keys)),
                        _full(b"stsc", 0, struct.pack(">IIII", 1, 1, n, 1)),
                        _full(b"stsz", 0, struct.pack(f">II{n}I", 0, n, *sizes)), _full(b"stco", 0, struct.pack(">II", 1, at + 16)))
            minf = _box(b"minf", _full(b"vmhd", 1, b"\0" * 8), _box(b"dinf", _full(b"dref", 0, struct.pack(">I", 1), _full(b"url ", 1))), stbl)
            mdia = _box(b"mdia", _full(b"mdhd", 0, struct.pack(">IIIIHH", 0, 0, scale, n * step, 0x55C4, 0)),
                        _full(b"hdlr", 0, b"\0" * 4, b"vide", b"\0" * 12, b"camera\0"), minf)
            ms = round(n * step * 1000 / scale)
            tkhd = _full(b"tkhd", 3, struct.pack(">IIIII", 0, 0, 1, 0, ms), b"\0" * 16, matrix, struct.pack(">II", w << 16, h << 16))
            mvhd = _full(b"mvhd", 0, struct.pack(">IIIIIH", 0, 0, 1000, ms, 0x10000, 0x100), b"\0" * 10, matrix, b"\0" * 24, struct.pack(">I", 2))
            f.write(_box(b"moov", mvhd, _box(b"trak", tkhd, mdia)))
            f.seek(at)
            f.write(struct.pack(">I4sQ", 1, b"mdat", end - at))
        if n < 2:
            return 0
        os.replace(part, dest)
        return n
    finally:
        part.unlink(missing_ok=True)
