"""Native installed graph core vs full graph. Usage: python3 tests/native-graph-build.py PREFIX/bin"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("assertions required")

bin_dir = Path(sys.argv[1]).resolve()
win = os.name == "nt"
linux = sys.platform.startswith("linux")
exe = ".exe" if win else ""
obj = ".obj" if win else ".o"
core = bin_dir / ("runelle2-graph-core" + exe)
reference = bin_dir / ("runelle2-graph" + exe)
rc = bin_dir / ("rc6_3" + exe)
runtime = bin_dir / "runtime-stage6-vheap.o"


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory(prefix="graph execution ") as tmp:
    project = Path(tmp).resolve()
    cache = project / "stage six"
    oracle = project / "reference"
    tools = project / "tools"
    tools.mkdir()
    program = cache / ("app" + exe)
    env = {k: os.environ[k] for k in ("SystemRoot", "OS", "TEMP", "TMP", "LIB", "INCLUDE",
                                     "PATHEXT", "LIBPATH", "VCToolsInstallDir", "SDKROOT",
                                     "DEVELOPER_DIR", "TMPDIR") if k in os.environ}
    env["LC_ALL"] = "C"
    if win:
        cc = Path(shutil.which("link.exe"))
        dirs = [Path(shutil.which(name)).parent for name in ("cl.exe", "link.exe", "rc.exe", "mt.exe")]
        dirs.append(Path(env["SystemRoot"]) / "System32")
        env["PATH"] = os.pathsep.join(map(str, dirs))
    elif linux:
        for tool in ("cc", "as", "ld"):
            (tools / tool).symlink_to(shutil.which(tool))
        cc = tools / "cc"
        env["PATH"] = str(tools)
    else:
        cc = Path("/usr/bin/cc")
        env["PATH"] = "/usr/bin:/bin"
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

    base = project / ("base module.runelle" if win else 'base "module".runelle')
    mid = project / "mid.runelle"
    app = project / "main.runelle"
    mid.write_text("module mid\nimport base\nexport fn calc() -> i64 { return answer() + 2i64 }\n")
    app.write_text("program\nimport mid\nextern fn r6_print_i64(n:i64) -> i64\n"
                   "fn main() -> i64 { r6_print_i64(calc()) return 0i64 }\n")
    common = ["--rc6", rc, "--rt6", runtime, "--cc", cc]
    graph = ["--module", "app", app.name, "--dep", "mid", "--module", "mid",
             mid.name, "--dep", "base", "--module", "base", base.name]
    cmd = [core, "build", *common, "--cache-dir", cache, "--entry", "app"]
    ref = [reference, *common, "--cache-dir", oracle, "--entry", "app",
           "--module", f"app={app.name}:mid", "--module", f"mid={mid.name}:base",
           "--module", f"base={base.name}", "-o", project / ("reference app" + exe), "--json"]

    def compare(number, compiled, relinked):
        report = json.loads(run(*ref))
        assert report["compiled"] == compiled and report["relinked"] == relinked
        expected = [("compile " if name in compiled else "skip ") + name
                    for name in report["order"]]
        expected.append("link app" if relinked else "skip link")
        actions = json.loads(run(*cmd, "--json", *graph))
        assert Path(actions["out"]) == program
        assert Path(actions["cacheFile"]) == cache / "app.link"
        assert Path(actions["cacheFile"]).is_file()
        # The reference uses a different cache layout. Check the complete
        # report after mapping those paths to the corresponding core files.
        report["out"] = actions["out"]
        report["cacheFile"] = actions["cacheFile"]
        for name in report["order"]:
            for field, suffix, key in [("objects", obj, "obj_path"), ("rmis", ".rmi", "rmi_path")]:
                path = cache / (name + suffix)
                assert Path(actions[field][name]) == path
                assert digest(path) == digest(Path(report[field][name]))
                report[field][name] = actions[field][name]
                report["modules"][name][key] = actions[field][name]
            assert Path(actions["modules"][name]["src"]) == Path(report["modules"][name]["src"])
            report["modules"][name]["src"] = actions["modules"][name]["src"]
        assert actions == report, (actions, report)
        if not compiled:
            assert run(*cmd, *graph).splitlines() == expected
        oracle_app = project / ("reference app" + exe)
        if linux:
            assert digest(program) == digest(oracle_app)
        assert run(program) == run(oracle_app) == str(number) + "\n"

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
    for name, change in [("base.rmi", "compile base"), ("mid" + obj, "compile mid"),
                         ("app.stamp", "compile app"), (program.name, "link app")]:
        broken = cache / name
        original = digest(broken)
        broken.write_bytes(b"corrupt")
        assert change in run(*cmd, *graph).splitlines()
        if linux or broken != program:
            assert digest(broken) == original
        else:
            assert run(program) == "73\n"
    compare(73, [], False)

    # Failure must leave the last successfully linked app intact.
    exe_hash = digest(program)
    src = base.read_text()
    base.write_text("module base\nexport fn\n")
    run(*cmd, *graph, error="compile step failed")
    base.write_bytes(bytes(1048577))
    run(*cmd, *graph, error="compile step failed")
    base.write_text(src)
    run(*cmd, *graph, "--dep", "app", error="cycle")
    run(*cmd, *graph, "--dep", "missing", error="unknown module")
    run(*cmd, "--module", "app", "-o", error="invalid source")
    run(*cmd, "--module", "..", app, error="module output name")
    if win or sys.platform == "darwin":
        run(*cmd, *graph, "--module", "BASE", app, error="module output name")
    if win:
        for bad in ("CON", "aux.txt", "COM1", "a:b"):
            run(*cmd, "--module", bad, app, error="module output name")
    fail_link = list(cmd)
    fail_link[fail_link.index("--cc")+1] = tools / "missing"
    run(*fail_link, *graph, error="link step failed")
    if linux:
        # Tool identity is checked by bytes in addition to its path. Replacing
        # the trusted linker symlink with false must force (and fail) a relink.
        real = cc.readlink()
        cc.unlink()
        cc.symlink_to(shutil.which("false"))
        run(*cmd, *graph, error="link step failed")
        cc.unlink()
        # The SHA reader accepts SDK toolchains above the old 4 MiB
        # cap, but must refuse an oversized file before reading it.
        with cc.open("wb") as sparse:
            sparse.truncate(512 * 1024 * 1024 + 1)
        run(*cmd, *graph, error="unreadable linker")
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
    assert digest(program) == exe_hash
    compare(73, [], False)
    print("Native Stage-6 DAG matches graph driver: reports, RMI, objects, link and execution")
