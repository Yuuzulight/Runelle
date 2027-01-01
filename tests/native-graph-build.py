"""Linux x64 installed graph core vs full graph. Usage: python3 tests/native-graph-build.py PREFIX/bin"""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("assertions required")

bin_dir = Path(sys.argv[1]).resolve()
core = bin_dir / "runelle2-graph-core"
reference = bin_dir / "runelle2-graph"
rc = bin_dir / "rc6_3"
runtime = bin_dir / "runtime-stage6-vheap.o"


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory(prefix="graph execution ") as tmp:
    project = Path(tmp)
    cache = project / "stage six"
    oracle = project / "reference"
    tools = project / "tools"
    tools.mkdir()
    for tool in ("cc", "as", "ld"):
        (tools / tool).symlink_to(shutil.which(tool))
    env = {"PATH": str(tools), "LC_ALL": "C"}
    assert not shutil.which("node", path=env["PATH"])

    def run(*args, error=None):
        proc = subprocess.run(args, cwd=project, capture_output=True, text=True,
                              env=env, timeout=30)
        if error is None:
            assert proc.returncode == 0 and not proc.stderr, proc
        else:
            assert proc.returncode == 1 and not proc.stdout and error in proc.stderr, proc
            assert "leaked handle" not in proc.stderr, proc
        return proc.stdout

    base = project / "base module.runelle"
    mid = project / "mid.runelle"
    app = project / "main.runelle"
    mid.write_text("module mid\nimport base\nexport fn calc() -> i64 { return answer() + 2i64 }\n")
    app.write_text("program\nimport mid\nextern fn r6_print_i64(n:i64) -> i64\n"
                   "fn main() -> i64 { r6_print_i64(calc()) return 0i64 }\n")
    common = ["--rc6", rc, "--rt6", runtime, "--cc", tools / "cc"]
    graph = ["--module", "app", app.name, "--dep", "mid", "--module", "mid",
             mid.name, "--dep", "base", "--module", "base", base.name]
    cmd = [core, "build", *common, "--cache-dir", cache, "--entry", "app"]
    ref = [reference, *common, "--cache-dir", oracle, "--entry", "app",
           "--module", f"app={app.name}:mid", "--module", f"mid={mid.name}:base",
           "--module", f"base={base.name}", "-o", project / "reference app", "--json"]

    def compare(number, compiled, relinked):
        report = json.loads(run(*ref))
        assert report["compiled"] == compiled and report["relinked"] == relinked
        expected = [("compile " if name in compiled else "skip ") + name
                    for name in report["order"]]
        expected.append("link app" if relinked else "skip link")
        if compiled:
            actions = json.loads(run(*cmd, "--json", *graph))
            assert actions == {key: report[key] for key in
                               ("mode", "target", "order", "compiled", "skipped", "relinked")}
        else:
            assert run(*cmd, *graph).splitlines() == expected
        for name in report["order"]:
            for field, suffix in [("objects", ".o"), ("rmis", ".rmi")]:
                assert digest(cache / (name + suffix)) == digest(Path(report[field][name]))
        assert digest(cache / "app") == digest(Path(report["out"]))
        assert run(cache / "app") == str(number) + "\n"

    order = ["base", "mid", "app"]
    base.write_text("module base\nexport fn answer() -> i64 { return 40i64 }\n")
    compare(42, order, True)
    stat = {p: (p.stat().st_mtime_ns, digest(p)) for p in cache.iterdir()}
    compare(42, [], False)
    assert stat == {p: (p.stat().st_mtime_ns, digest(p)) for p in cache.iterdir()}

    base.write_text(base.read_text().replace("40i64", "71i64"))
    compare(73, ["base"], True)
    base.write_text(base.read_text() + "export fn bonus() -> i64 { return 5i64 }\n")
    compare(73, order, True)

    # Repair each damaged artifact before executing any application.
    for name, change in [("base.rmi", "compile base"), ("mid.o", "compile mid"),
                         ("app.stamp", "compile app"), ("app", "link app")]:
        broken = cache / name
        original = digest(broken)
        broken.write_bytes(b"corrupt")
        assert change in run(*cmd, *graph).splitlines()
        assert digest(broken) == original
    compare(73, [], False)

    # Failure must leave the last successfully linked app intact.
    exe_hash = digest(cache / "app")
    src = base.read_text()
    base.write_text("module base\nexport fn\n")
    run(*cmd, *graph, error="compile step failed")
    base.write_bytes(bytes(1048577))
    run(*cmd, *graph, error="compile step failed")
    base.write_text(src)
    run(*cmd, *graph, "--dep", "app", error="cycle")
    run(*cmd, *graph, "--dep", "missing", error="unknown module")
    run(*cmd, "--module", "app", "-o", error="invalid source")
    fail_link = list(cmd)
    fail_link[fail_link.index("--cc")+1] = tools / "missing"
    run(*fail_link, *graph, error="link step failed")
    # Tool identity is checked by bytes in addition to its path. Replacing
    # the trusted linker symlink with false must force (and fail) a relink.
    cc = tools / "cc"
    real = cc.readlink()
    cc.unlink()
    cc.symlink_to(shutil.which("false"))
    run(*cmd, *graph, error="link step failed")
    cc.unlink()
    cc.write_bytes(bytes(4194305))
    run(*cmd, *graph, error="exceeds 4 MiB")
    cc.unlink()
    cc.symlink_to(real)
    # Reject existing unrelated directories and lexical cache/input overlap.
    unsafe = list(cmd)
    unsafe[unsafe.index("--cache-dir")+1] = project
    run(*unsafe, *graph, error="dedicated")
    other = project / "occupied"
    other.mkdir()
    marker = other / "app"
    marker.write_text("do not replace")
    unsafe[unsafe.index("--cache-dir")+1] = other
    run(*unsafe, *graph, error="dedicated")
    assert marker.read_text() == "do not replace"
    run(*cmd, "--module", "app", cache / "app", error="dedicated")
    assert digest(cache / "app") == exe_hash
    compare(73, [], False)
    print("Native Stage-6 DAG matches graph driver: reports, RMI, objects, link and execution")
