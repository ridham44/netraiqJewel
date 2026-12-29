import cv2
import numpy as np

from jg.recorder import FrameBuffer, PacketBuffer


def numbered(i, w=640, h=360):
    f = np.zeros((h, w, 3), np.uint8)
    f[:, i * 4:i * 4 + 4] = 255                         # where the white bar stands = picture number
    return f


def play(path):
    c, out = cv2.VideoCapture(str(path)), []
    fourcc = int(c.get(cv2.CAP_PROP_FOURCC)).to_bytes(4, "little").decode().lower()
    while True:
        ok, f = c.read()
        if not ok:
            return fourcc, c.get(cv2.CAP_PROP_FPS), out
        out.append(int(f[:, :, 1].mean(0).argmax()) // 4)


def test_pictures_clip_has_the_right_seconds(tmp_path):
    b = FrameBuffer(keep_s=20, fps=8)
    for i in range(25 * 30):                             # 30 s at 25/s; only the last 20 s are kept
        b.add(numbered(i // 25), 1000 + i / 25)
    assert 19 <= b.items[-1][0] - b.items[0][0] <= 20.1
    start, secs = b.write(1015, 1025, tmp_path / "a.mp4")
    codec, fps, pics = play(tmp_path / "a.mp4")
    assert codec in ("h264", "avc1") and abs(fps - 8) < 0.5 and abs(secs - 10) < 0.5 and abs(start - 1015) < 0.2
    assert pics[0] == 15 and pics[-1] == 25
    assert b.write(5, 9, tmp_path / "b.mp4") is None and not (tmp_path / "b.mp4").exists()


def test_camera_packets_clip(tmp_path):
    """The compressed video of a file stands in for a camera: packets in, the wanted seconds out."""
    src = tmp_path / "cam.mp4"
    w = cv2.VideoWriter(str(src), cv2.CAP_MSMF, cv2.VideoWriter_fourcc(*"H264"), 10, (640, 360))
    for i in range(150):
        w.write(numbered(i))
    w.release()
    c = cv2.VideoCapture(str(src), cv2.CAP_FFMPEG, [cv2.CAP_PROP_FORMAT, -1])
    b = PacketBuffer("test", str(src), 60)
    b.codec, b.size = "h264", (640, 360)
    i = 0
    while True:
        ok, d = c.read()
        if not ok:
            break
        b.items.append((2000 + i / 10, bool(c.get(cv2.CAP_PROP_LRF_HAS_KEY_FRAME)), d.tobytes(), i))
        i += 1
    assert i == 150
    keys = [k for k, x in enumerate(b.items) if x[1] and k <= 50]
    start, secs = b.write(2005, 2012, tmp_path / "out.mp4")          # copied: starts at the key frame before
    codec, _, pics = play(tmp_path / "out.mp4")
    assert codec in ("h264", "avc1") and pics == list(range(keys[-1], 121)) and abs(start - 2000 - keys[-1] / 10) < 0.01
    assert abs(secs - len(pics) / 10) < 0.1
    # a turned camera (also: H.265) is decoded and written again: exactly the wanted seconds, nothing left behind
    b.rotate = cv2.ROTATE_180
    start, secs = b.write(2005, 2012, tmp_path / "turned.mp4")
    c = cv2.VideoCapture(str(tmp_path / "turned.mp4"))
    assert start == 2005 and abs(secs - 7) < 0.3
    f = c.read()[1]
    assert (639 - int(f[:, :, 1].mean(0).argmax())) // 4 == 50
    assert sorted(p.name for p in tmp_path.iterdir()) == ["cam.mp4", "out.mp4", "turned.mp4"]
