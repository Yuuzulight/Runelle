"""Check a relocated meter executable against a pure RGB/PCM model."""
import argparse
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

REPLAYS = {
    "A": [("click", 80, 24), ("space",), ("resize", 128, 80),
          ("click", 51, 36), ("space",), ("close",)],
    "B": [("resize", 64, 48), ("click", 0, 10), ("space",),
          ("space",), ("click", 63, 11), ("close",)],
}


def frame(w, h, level, muted):
    """Classify each pixel by its quarter of the screen."""
    active = (248, 160, 70) if muted else (46, 210, 174)
    for y in range(h):
        for x in range(w):
            bar, column = divmod(x, w // 4)
            height = (bar + 1) * (h - 16) // 4
            if 2 <= column < w // 4 - 2 and 2 <= h - 1 - y < height + 2:
                yield from active if bar <= level else (28, 55, 76)
            else:
                yield from (12, 22, 32)

    amplitude = 0 if muted else (level + 1) * 256
    cycle = struct.pack("<16h", *([amplitude] * 8 + [-amplitude] * 8))
    yield from cycle * 8


def expected(replay):
    w, h, level, muted = 96, 64, 1, False
    digest = 14695981039346656037
    for event in [("initial",), *REPLAYS[replay]]:
        match event:
            case ("initial",):
                pass
            case ("click", x, y) if 0 <= x < w and 0 <= y < h:
                level = x * 4 // w
            case ("space",):
                muted = not muted
            case ("resize", w, h):
                pass
            case ("close",):
                return digest
            case _:
                raise ValueError(event)
        for byte in frame(w, h, level, muted):
            digest = ((digest ^ byte) * 1099511628211) & 0xffffffffffffffff
    raise ValueError("missing close event")


def check(binary, reject):
    digests = {name: expected(name) for name in REPLAYS}
    env = {"PATH": "", "LC_ALL": "C", "SDL_VIDEODRIVER": "invalid-video",
           "SDL_AUDIODRIVER": "invalid-audio"}
    if os.name == "nt":
        env["SystemRoot"] = os.environ["SystemRoot"]
    with tempfile.TemporaryDirectory(prefix="meter-") as tmp:
        exe = shutil.copy(binary, Path(tmp) / binary.name)
        cwd = Path(tmp) / "empty"
        cwd.mkdir()

        def run(args, status, output):
            result = subprocess.run(
                [exe, *args], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                capture_output=True, timeout=10, check=False,
            )
            if result.returncode != status or result.stdout != output or result.stderr:
                raise SystemExit(
                    f"{args!r} expected {(status, output)!r}, got "
                    f"{(result.returncode, result.stdout)!r}, stderr {result.stderr!r}"
                )

        for args in [[], ["--replay"], ["A"], ["--replay", "C"],
                     ["--replay", "A", "extra"]]:
            run(args, 2, b"")
        for name in "ABBA":
            output = f"{digests[name]}{os.linesep}".encode("ascii")
            run(["--replay", name], 4 if reject else 0, b"" if reject else output)
        if any(cwd.iterdir()):
            raise SystemExit("unexpected files in working directory")

    if reject:
        print("second block refused, session closed without output")
    else:
        for name, digest in digests.items():
            print(name, digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--reject-second", action="store_true")
    args = parser.parse_args()
    check(args.binary.resolve(strict=True), args.reject_second)
