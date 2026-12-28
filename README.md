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
| `datasets/` | downloaded test / training data (not in git) |

Status: **M1** plus: the **site engine** (ALL the shop's cameras in one process: overhead, face, corners, middle; one
shop-wide number per person across cameras via floor calibration + appearance; staff / customer decided once), the
**Notifications** page (categories, date range, evidence player with red marks, review), and the **custody rules with
shop tags** (a customer's own untagged jewellery never alarms; tray short / tray swap / tag removed / left with customer).
Alarms and warnings themselves need the jewellery / tray detector (M2); today only system notices are real.

Measured on the development PC (i9-9880H, Intel UHD 630, 16 GB): the person model does ~20 pictures/s on the Intel
graphics + ~9 on the processor = ~29 pictures/s shared by all cameras (`engine/tools/bench.py`). 8 cameras (2 counters
with overhead + face, 4 corner / middle) ran at 28.9 pictures/s in proportion to their targets (overhead 6.6 of 8, face
3.2 of 4, wide 2.5 of 3), 875 MB of memory.

## Development setup (Windows)

```powershell
# engine (Python 3.12)
py -3.12 -m venv engine\.venv          # or: %LOCALAPPDATA%\Programs\Python\Python312\python.exe -m venv engine\.venv
engine\.venv\Scripts\pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
engine\.venv\Scripts\pip install -r engine\requirements.txt
engine\.venv\Scripts\python engine\tools\fetch_models.py
engine\.venv\Scripts\python engine\tools\export_openvino.py      # person model on the Intel graphics chip
engine\.venv\Scripts\python -m pytest engine\tests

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
