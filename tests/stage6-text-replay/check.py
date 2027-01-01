"""Linux text replay acceptance. Pass a trusted software or SDL dummy executable."""
import argparse
from pathlib import Path
import random
import shutil
import subprocess
import tempfile


# Each row is a 5-bit mask, most significant pixel first.
FONT = {
    "A": (0, 0, 14, 17, 17, 31, 17, 17, 17),
    "B": (0, 0, 30, 17, 17, 30, 17, 17, 30),
    "é": (2, 4, 0, 14, 17, 31, 16, 17, 14),
    "Ω": (0, 0, 14, 17, 17, 17, 10, 10, 27),
    "中": (0, 4, 31, 21, 21, 31, 4, 4, 4),
    " ": (0,) * 9,
}
FALLBACK = (31, 17, 21, 17, 21, 17, 21, 17, 31)
EXAMPLES = {
    "mixed": ["AéΩ中🙂", ":left", ":back", "B", ":right", ":back"],
    "clipped": ["AB中éΩA", ":left", ":left", ":left", ":left", ":right", "🙂"],
    "clamped": [":left", ":back", "A", ":right", ":back", ":right"],
    "combining": ["é", "e\u0301", ":back", ":left", " Ω", ":right", ":back"],
    "full": ["A" * 16, ":back", "B"],
    "bytes31": ["🙂" * 7 + "中", ":left", ":back"],
    "literal": [":left!", ":back", ":Left", ":right"],
    "fallback-a": ["🙂"], "fallback-b": ["🙃"],
    "limits": ["\u00a0\ud7ff\ue000\U0010ffff", ":left", "é"],
}
INVALID = {
    "missing": [], "too many": ["A"] * 9, "empty": [""], "late empty": ["A", ""],
    "bytes32": ["🙂" * 8], "scalars17": ["A" * 17], "late overflow": ["B" * 16, "é"],
    "c0": ["a\x01b"], "newline": ["A\n"], "del": ["\x7f"], "c1": ["\x80"], "c1 end": ["\x9f"],
    "overlong": [b"\xc0\xaf"], "truncated": [b"\xe2\x82"], "continuation": [b"\x80"],
    "surrogate": [b"\xed\xa0\x80"], "above max": [b"\xf4\x90\x80\x80"],
    "late invalid": ["A", b"\xf0\x80\x80\x80"],
}


def frame(text, caret):
    # Map each destination pixel back to a glyph, never blit outside the viewport.
    scroll = max(0, 6 * caret - 20)
    for y in range(16):
        for x in range(32):
            if not (4 <= x < 28 and 4 <= y < 12):
                yield from (18, 24, 30)
                continue
            index, column = divmod(x - 4 + scroll, 6)
            if index == caret and column == 0:
                yield from (128, 24, 60)
            elif (index < len(text) and column < 5 and
                  FONT.get(text[index], FALLBACK)[y - 3] & (16 >> column)):
                yield from (16, 32, 48)
            else:
                yield from (240, 244, 248)


def expected(events):
    left = right = ""
    result = 14695981039346656037
    logical = result
    for event in [None, *events]:
        if event == ":left":
            left, right = left[:-1], left[-1:] + right
        elif event == ":right":
            left, right = left + right[:1], right[1:]
        elif event == ":back":
            left = left[:-1]
        elif event is not None:
            left += event
        for word in (len(left + right), len(left), *map(ord, left + right)):
            logical = ((logical ^ word) * 1099511628211) & 0xffffffffffffffff
        for byte in frame(left + right, len(left)):
            result = ((result ^ byte) * 1099511628211) & 0xffffffffffffffff
    return result, logical


def seeded():
    rng = random.Random(612)
    for i in range(24):
        # At most eight two-scalar commits. Every generated replay fits the field.
        yield f"seed-{i}", rng.choices(
            ["A", "B", " ", "éΩ", "中", "🙂", "AB", ":left", ":right", ":back"], k=8)


def check(binary, fault):
    with tempfile.TemporaryDirectory(prefix="text replay ") as tmp:
        exe = shutil.copy(binary, Path(tmp) / "probe")
        cwd = Path(tmp) / "empty"
        cwd.mkdir()

        def invoke(name, events, status, output=b""):
            args = [item.encode("utf-8") if isinstance(item, str) else item for item in events]
            proc = subprocess.run(
                [exe, *args], cwd=cwd, capture_output=True, stdin=subprocess.DEVNULL,
                env={"PATH": "", "LC_ALL": "C", "SDL_VIDEODRIVER": "invalid",
                     "SDL_AUDIODRIVER": "invalid"}, timeout=10)
            if (proc.returncode, proc.stdout, proc.stderr) != (status, output, b""):
                raise SystemExit(f"{name} {events!r} expected {(status, output)!r}, "
                                 f"got {(proc.returncode, proc.stdout, proc.stderr)!r}")

        for name, events in INVALID.items():
            invoke(name, events, 2)
        valid = [*EXAMPLES.items(), *seeded()]
        a, b = expected(["🙂"]), expected(["🙃"])
        if a[0] != b[0] or a[1] == b[1]:
            raise SystemExit("fallback must preserve distinct logical text")
        for name, events in valid:
            if fault:
                invoke(name, events, 4)
            else:
                digest, logical = expected(events)
                invoke(name, events, 0, f"{digest}\n{logical}\n".encode("ascii"))
                if name in EXAMPLES:
                    print(name, digest, logical)
        if any(cwd.iterdir()):
            raise SystemExit("unexpected file in working directory")
        if not fault:
            print(sum(1 + len(events) for _, events in valid), "frames")
        print(len(INVALID), "invalid,", len(valid), "faults" if fault else "replays")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--fault", action="store_true")
    options = parser.parse_args()
    check(options.binary.resolve(strict=True), options.fault)
