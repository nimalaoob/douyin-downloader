# -*- mode: python ; coding: utf-8 -*-
# PyInstaller one-dir spec for the Douzy Personal sidecar.
# Build (Windows, from the repo root):
#   pyinstaller --noconfirm --clean desktop/build/sidecar.spec
import os
from PyInstaller.utils.hooks import collect_submodules

root = os.path.abspath(os.path.join(SPECPATH, "..", ".."))

hidden = [
    "desktop.server.app",
    "desktop.server.jobs",
    "desktop.server.deps",
    "desktop",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "anyio._backends._asyncio",
]
try:
    hidden += collect_submodules("core")
except Exception:
    pass

a = Analysis(
    [os.path.join(root, "desktop", "build", "sidecar_entry.py")],
    pathex=[root],
    binaries=[],
    datas=[],
    hiddenimports=hidden,
    hookspath=[],
    runtime_hooks=[],
    excludes=["playwright", "whisper", "tkinter", "matplotlib", "numpy", "pandas"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="douzy-sidecar",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="douzy-sidecar",
)
