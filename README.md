# NetraIQ JewelGuard

Offline Windows system that watches jewellery shop counters through CCTV and records evidence (clips from both
cameras, face photo, timeline) when a customer steals or tries to steal a piece. The system never accuses anybody:
the manager reviews every alarm. Design and build prompt: `Jewellery-Theft-Detection - Idea and Build Prompt.txt`;
structure and data model: [docs/M1-proposal.md](docs/M1-proposal.md); model and dataset licences:
[LICENSES-MODELS.md](LICENSES-MODELS.md).

| Folder | What |
|---|---|
| `engine/` | Python site engine: all cameras in one process (`jewelguard.py`, modules in `jg/`). Based on NetraIQ WorkPass's engine |
| `app/` | Electron + React + SQLite desktop app (from NetraIQ WorkPass `desktop/`) |
| `training/` | model comparison and export tools (own `.venv` with transformers + CLIP; nothing here ships) |
| `datasets/` | downloaded test / training data (not in git) |

Status: **M1** plus: the **site engine** (ALL the shop's cameras in one process: overhead, face, corners, middle; one
shop-wide number per person across cameras via floor calibration + appearance; staff / customer decided once), the
**Notifications** page (categories, date range, evidence player with red marks, review), and the **custody rules with
shop tags** (a customer's own untagged jewellery never alarms; tray short / tray swap / tag removed / left with customer).

**M2** (29 Dec 2026): zero-shot jewellery detection + hands on the overhead cameras (`engine/jg/pieces.py`, `hands.py`,
`detectors/`), tray counting (`trays.py`), a rolling video buffer and clips from both cameras (`recorder.py`,
`mp4copy.py`, `evidencewriter.py`), the **Save clip** button and tray history on the Live page. M2 raises **no alarms**:
the rules are M3.

What the zero-shot models can and cannot do (measured on stock jewellery clips and one staged tray, not shop footage):

| | Result |
|---|---|
| Same tray, 6 looks with small light / position changes | ~12 rings: counted 11-13. Full tray (~60 counted): 59-66 |
| Rings removed, ~12-ring tray (counted 12) | 1 removed: 11 (inside the noise). 2: 10. 5: 9 |
| Rings removed, full tray (counted 60) | 1 / 2 / 5 removed: 57 / 55 / 60: **no use** |
| Shop tag seen or not | not possible without training (M5) |

So a difference inside the noise, or a tray handled after its last count, is recorded as `unsure`, never `short` or
`returned`. One tray per tray area at a time. Set overhead and face cameras to **H.264**: their video is then copied
unchanged into the clip (about 3-15 MB for 30 s); H.265 is re-encoded (about 40 MB, 12.5 pictures/s). The buffer is a
second connection to each counter camera. The app keeps the PC from sleeping while it runs, but closing a laptop's lid still
puts it to sleep.

Measured on the development PC (i9-9880H, Intel UHD 630, 16 GB): the person model does ~20 pictures/s on the Intel
graphics + ~9 on the processor = ~29 pictures/s shared by all cameras (`engine/tools/bench.py`). 8 cameras (2 counters
with overhead + face, 4 corner / middle) ran at 28.9 pictures/s in proportion to their targets (overhead 6.6 of 8, face
3.2 of 4, wide 2.5 of 3), 875 MB of memory. With M2 (jewellery detection on both counters) the same 8 cameras get ~20
pictures/s (overhead 4.4, face 2.2, wide 1.6), 1.2 GB; up to ~2 GB once a tray has been counted.

## Development setup (Windows)

```powershell
# engine (Python 3.12)
py -3.12 -m venv engine\.venv          # or: %LOCALAPPDATA%\Programs\Python\Python312\python.exe -m venv engine\.venv
engine\.venv\Scripts\pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
engine\.venv\Scripts\pip install -r engine\requirements.txt
engine\.venv\Scripts\python engine\tools\fetch_models.py
engine\.venv\Scripts\python engine\tools\export_openvino.py      # person model on the Intel graphics chip
engine\.venv\Scripts\python -m pytest engine\tests
# zero-shot models (once): training\.venv = Python 3.12 + transformers + Ultralytics' CLIP; yolov8s-worldv2.pt in training\weights
training\.venv\Scripts\python training\export_zeroshot.py world
training\.venv\Scripts\python training\export_zeroshot.py owl

# app (Node 22) - from PowerShell, not Git Bash
cd app
npm ci --ignore-scripts                 # better-sqlite3 ships a prebuilt win32-x64 binary; no compiler needed
node node_modules\electron\install.js   # downloads Electron (checked against the package's checksums)
npm run build
npx electron .
```

The Microsoft Visual C++ runtime must be on the PC (PyTorch, Electron's native modules). On a PC without it and
without administrator rights: `engine\.venv\Scripts\pip install msvc-runtime`, then copy the `*140*.dll` files from
`engine\.venv\Scripts\` to `engine\.venv\Lib\site-packages\torch\lib\`, next to `node.exe` and to
`app\node_modules\electron\dist\` (this is how the development PC was set up on 28 Dec 2026).

### Try it without cameras

```powershell
# engine alone, playing a recorded video (Kaggle "Shoplifting Video Dataset", CC BY 4.0, in datasets/)
engine\.venv\Scripts\python engine\tools\make_demo.py --cameras 8
engine\.venv\Scripts\python engine\jewelguard.py --home engine\_dev_site         # http://127.0.0.1:8101/video?cam=<camera id>

# the app with test data kept out of the real data folder
$env:JG_DATA = "$env:TEMP\jgdata"; npx electron .     # once, to create the database; then close it
node scripts\seed-demo.cjs $env:JG_DATA datasets\kaggle-shoplifting-kipshidze
node scripts\seed-samples.cjs $env:JG_DATA <ffmpeg.exe> datasets\kaggle-shoplifting-kipshidze engine\.venv\Scripts\python.exe   # SAMPLE notifications (with red marks)
npx electron .
```

`JG_SELFTEST=<folder>` (with `JG_SELFTEST_PAGES=live,notifications,...`) saves a picture of each page.

## Open items before an installer

- `scripts/prepare-engine.ps1` still has WorkPass's paths: point it at `engine/` and `engine/.venv`, and ship the
  Visual C++ runtime (or its DLLs) with the installer.
- The test videos are side views of a table, not overhead counter footage: M2 (jewellery detection) needs real or
  staged overhead recordings from the shop.
