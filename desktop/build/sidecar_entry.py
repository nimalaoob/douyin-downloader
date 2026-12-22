"""PyInstaller entry point for the Douzy Personal desktop sidecar.

Equivalent to ``python -m desktop.server.app`` but written as a plain script
so PyInstaller can freeze it without package-relative import surprises.
"""
import os
import sys

# In a frozen one-dir build the repo modules live next to the exe in _internal.
if getattr(sys, "frozen", False):
    base = os.path.dirname(sys.executable)
    internal = os.path.join(base, "_internal")
    for p in (base, internal):
        if p not in sys.path:
            sys.path.insert(0, p)

from desktop.server.app import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
