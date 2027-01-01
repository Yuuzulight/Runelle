"""Compile four target graphs with an installed kit. Never link or execute output."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("assertions required")

bin_dir = Path(sys.argv[1]).resolve()
exe = ".exe" if os.name == "nt" else ""
env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ}
env["PATH"] = ""
targets = ("x64-elf", "arm64-elf", "arm64-macho", "win64-coff")


def verify_object(target, data):
    if target.endswith("-elf"):
        assert data.startswith(b"\x7fELF\x02\x01")
        assert int.from_bytes(data[18:20], "little") == (62 if target == "x64-elf" else 183)
    elif target == "arm64-macho":
        assert data[:8] == bytes.fromhex("cf fa ed fe 0c 00 00 01")
    else:
        assert data[:2] == bytes.fromhex("64 86")


with tempfile.TemporaryDirectory(prefix="cross graphs ") as tmp:
    root = Path(tmp).resolve()
    cache = root / "core cache"
    manifest = root / "runelle2.json"
    src = root / "base module.runelle"
    src.write_bytes(b"module base\nexport fn answer() -> i64 { return 42i64 }\n")
    (root / "app.runelle").write_bytes(b"program\nimport base\nfn main() -> i64 { return answer() }\n")
    graph = {"entry": "app", "target": "arm64-macho",
             "modules": {"app": {"src": "app.runelle", "deps": ["base"]},
                         "base": {"src": src.name}}}
    manifest.write_text(json.dumps(graph))
    flags = ["--rc6", bin_dir / ("rc6_3" + exe), "--rt6", root / "missing runtime",
             "--cc", root / "missing linker"]
    core = [bin_dir / ("runelle2-graph-core" + exe), "build", *flags, "--cache-dir", cache]
    driver = [bin_dir / ("runelle2-graph" + exe), *flags]

    def run(*args, error=None):
        p = subprocess.run(args, cwd=root, env=env, capture_output=True, timeout=45)
        if error:
            assert p.returncode == 1 and error in p.stderr and not p.stdout, p
            assert b"leaked handle" not in p.stderr, p
        else:
            assert p.returncode == 0 and not p.stderr, p
            return json.loads(p.stdout)

    def compare(target, compiled):
        options = ["--compile-only", "--json", "--manifest", manifest]
        if target != graph["target"]:
            options.extend(["--target", target])
        actual = run(*core, *options)
        expected = run(*driver, "--cache-dir", root / ("ref-" + target), *options)
        directory = cache / ("compile-" + target)
        assert actual["target"] == target and actual["compiled"] == compiled, actual
        assert actual["out"] is None and actual["relinked"] is False
        stamp = Path(actual["cacheFile"])
        assert stamp == directory / "app.stamp" and stamp.is_file()
        expected["cacheFile"] = actual["cacheFile"]
        for name in ("base", "app"):
            for key, field in (("objects", "obj_path"), ("rmis", "rmi_path")):
                path = Path(actual[key][name])
                assert path.parent == directory and path.stem == name
                assert actual["modules"][name][field] == actual[key][name]
                data = path.read_bytes()
                assert data == Path(expected[key][name]).read_bytes()
                if key == "objects":
                    assert path.suffix == (".obj" if target == "win64-coff" else ".o")
                    verify_object(target, data)
                else:
                    assert data.startswith(b"RMI1\nHASH ")
                expected[key][name] = actual[key][name]
                expected["modules"][name][field] = actual[key][name]
            row = actual["modules"][name]
            assert Path(row["src"]) == Path(expected["modules"][name]["src"])
            expected["modules"][name]["src"] = row["src"]
        assert actual == expected, (actual, expected)

    def snapshot():
        return {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in cache.rglob("*") if p.is_file()}

    run(*core, "--compile-only", "--target", "unknown", error=b"unsupported target")
    # At least one of these two targets always differs from the host.
    foreign = "x64-elf" if sys.platform == "darwin" else "arm64-macho"
    run(*core, "--target", foreign, error=b"require --compile-only")
    assert not cache.exists()
    for arch in targets:
        compare(arch, ["base", "app"])
    before = snapshot()
    run(*core, "--compile-only", "--target", "unknown", error=b"unsupported target")
    run(*core, "--target", foreign, error=b"require --compile-only")
    for arch in reversed(targets):
        compare(arch, [])
    assert before == snapshot()

    src.write_bytes(src.read_bytes().replace(b"42i64", b"71i64"))
    for arch in targets:
        compare(arch, ["base"])
    src.write_bytes(src.read_bytes() + b"export fn bonus() -> i64 { return 5i64 }\n")
    for arch in targets:
        compare(arch, ["base", "app"])

    # Corrupt one target and recover through the explicit module interface.
    before = snapshot()
    damaged = cache / "compile-x64-elf" / "base.o"
    damaged.write_bytes(b"bad")
    report = run(*core, "--entry", "app", "--compile-only", "--target", "linux-x64",
                 "--json", "--module", "app", root / "app.runelle", "--dep", "base",
                 "--module", "base", src)
    assert report["compiled"] == ["base"] and report["target"] == "x64-elf", report
    assert damaged.read_bytes() == before[damaged][1]
    for path, state in snapshot().items():
        if "compile-x64-elf" not in path.parts:
            assert before[path] == state
    assert not any(p.name in ("app", "app.exe", "app.link") for p in cache.rglob("*"))
    print("Four compile-only graph targets match reference artifacts, reports and invalidation")
