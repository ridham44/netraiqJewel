# Prepares the Python camera AI for the installer (run once on the build PC, before `npm run dist`; adapted from NetraIQ
# WorkPass desktop/scripts/prepare-engine.ps1):
#   app\python\   the embeddable Python 3.12 (python.org) + the engine's packages, copied from engine\.venv (CPU PyTorch,
#                 Ultralytics, OpenVINO, OpenCV, MediaPipe, Flask, ...) without development-only packages, plus the
#                 Microsoft Visual C++ runtime DLLs, so the client PC needs no Python, no internet and no VC++ install.
#   The models are not copied: electron-builder takes them from engine\models (see electron-builder.yml).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\prepare-engine.ps1 [-Venv <path>]
param(
  [string]$Venv = (Join-Path $PSScriptRoot "..\..\engine\.venv"),
  [string]$PyVersion = "3.12.10"
)
$ErrorActionPreference = "Stop"
$app = Resolve-Path (Join-Path $PSScriptRoot "..")
$engine = Resolve-Path (Join-Path $app "..\engine")
$py = Join-Path $app "python"

# ---------------------------------------------------------------- Python
$venvPy = Join-Path $Venv "Scripts\python.exe"
if (-not (Test-Path $venvPy)) { throw "Engine environment not found: $Venv (see README: development setup)" }
$ver = & $venvPy -c "import sys; print('%d.%d' % sys.version_info[:2])"
if ($ver -ne "3.12") { throw "The engine environment is Python $ver; this script expects 3.12 (change -PyVersion to match)." }
if (-not (Test-Path (Join-Path $py "python.exe"))) {
  $zip = Join-Path $env:TEMP "python-$PyVersion-embed-amd64.zip"
  if (-not (Test-Path $zip)) {
    Write-Host "Downloading the embeddable Python $PyVersion (build PC only; the client needs no internet)"
    Invoke-WebRequest "https://www.python.org/ftp/python/$PyVersion/python-$PyVersion-embed-amd64.zip" -OutFile $zip
  }
  New-Item -ItemType Directory -Force $py | Out-Null
  Expand-Archive $zip -DestinationPath $py -Force
  # let the embedded Python find site-packages and the engine (an embedded Python ignores the script folder)
  $pth = Get-ChildItem $py -Filter "python3*._pth" | Select-Object -First 1
  Set-Content $pth.FullName -Encoding ascii -Value @("python312.zip", ".", "Lib\site-packages", "..\engine", "import site")
}
$site = Join-Path $py "Lib\site-packages"
Write-Host "Copying engine packages from $Venv (development-only packages left out)"
New-Item -ItemType Directory -Force $site | Out-Null
$skip = @("__pycache__", "pip", "setuptools", "_distutils_hack", "kaggle", "kagglesdk", "pytest", "_pytest", "pluggy", "iniconfig")
robocopy (Join-Path $Venv "Lib\site-packages") $site /MIR /NFL /NDL /NJH /NJS /NP /XD @skip /XF distutils-precedence.pth | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copying site-packages failed ($LASTEXITCODE)" }
# Visual C++ runtime next to python.exe (PyTorch / OpenCV need it; a clean Windows may not have it): from Windows, or from the
# msvc-runtime package in the engine environment (development PC without the redistributable)
$dlls = "msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "msvcp140_atomic_wait.dll", "vcruntime140.dll", "vcruntime140_1.dll",
        "vcruntime140_threads.dll", "concrt140.dll", "vcomp140.dll"
foreach ($dll in $dlls) {
  foreach ($src in (Join-Path $env:WINDIR "System32\$dll"), (Join-Path $Venv "Scripts\$dll")) {
    if ((Test-Path $src) -and -not (Test-Path (Join-Path $py $dll))) { Copy-Item $src $py }
  }
  if (-not (Test-Path (Join-Path $py $dll))) { Write-Warning "Visual C++ runtime file missing: $dll (pip install msvc-runtime in engine\.venv)" }
}
$ErrorActionPreference = "Continue"   # Python warnings on stderr are not failures; the exit code is checked
& (Join-Path $py "python.exe") -c "import torch, ultralytics, cv2, mediapipe, flask, yaml, psutil, lap, openvino; print('engine packages OK: torch', torch.__version__, 'openvino', openvino.__version__)"
if ($LASTEXITCODE -ne 0) { throw "the bundled Python cannot load the engine packages" }
$ErrorActionPreference = "Stop"

# ---------------------------------------------------------------- models (taken by electron-builder from engine\models)
foreach ($m in "yolo11n-pose.pt", "yolo11n-pose_openvino_model\yolo11n-pose.xml", "face\face_detection_yunet_2023mar.onnx",
               "face\auraface_glintr100.onnx", "face\face_recognition_sface_2021dec.onnx", "reid\person_reid_youtu_2021nov.onnx",
               "hands\hand_landmarker.task", "zeroshot\yolov8s-worldv2-jewel_openvino_model\yolov8s-worldv2-jewel.xml", "zeroshot\owlv2-jewel\model.xml") {
  if (-not (Test-Path (Join-Path $engine "models\$m"))) { Write-Warning "model missing: $m (run engine\tools\fetch_models.py, export_openvino.py and training\export_zeroshot.py)" }
}
Write-Host "Ready: $py. Now run: npm run dist"
