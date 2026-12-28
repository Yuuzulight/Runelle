"""Private native smoke test, from scratch containing ./greet."""
import runpy
from pathlib import Path

oracle = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'workflows' / 'oracle.py'))
oracle['check'](['./greet'])
