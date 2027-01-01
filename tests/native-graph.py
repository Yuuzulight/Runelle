"""Run against a staged installation: python3 tests/native-graph.py PREFIX/bin."""
import hashlib
import json
import os
import platform
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("assertions required")

BIN = Path(sys.argv[1]).resolve()
WIN = os.name == "nt"
MAC = sys.platform == "darwin"
SUFFIX = ".exe" if WIN else ""
TARGET = ("win64-coff" if WIN else "arm64-macho" if MAC else
          "arm64-elf" if platform.machine().lower() == "aarch64" else "x64-elf")
COMPILER = BIN / ("rc6_3" + SUFFIX)
# Make even a PATH-based fallback to Node impossible. cc needs as and ld.
with tempfile.TemporaryDirectory(prefix="Runelle graph ") as root:
    work = Path(root)
    tools = work / "toolchain"
    tools.mkdir()
    env = {"LC_ALL": "C", "PATH": str(tools)}
    if WIN:
        for key in ("SystemRoot", "TEMP", "TMP", "LIB", "LIBPATH"):
            if key in os.environ:
                env[key] = os.environ[key]
        # Run from an x64 Native Tools prompt with the Windows SDK selected.
        linker = Path(os.environ["VCToolsInstallDir"]) / "bin/Hostx64/x64/link.exe"
        assert linker.exists()
        env["PATH"] = os.pathsep.join([str(linker.parent), str(Path(env["SystemRoot"]) / "System32")])
    elif MAC:
        # Apple's compiler driver locates the SDK using xcrun.
        env["PATH"] = "/usr/bin:/bin"
    else:
        for name in ("cc", "as", "ld"):
            (tools / name).symlink_to(shutil.which(name))
    assert shutil.which("node", path=env["PATH"]) is None

    def run(*args, error=None):
        proc = subprocess.run(args, cwd=work, env=env, capture_output=True,
                              timeout=30, text=True)
        if error is not None:
            assert proc.returncode == 1 and not proc.stdout and error in proc.stderr, proc
        else:
            assert proc.returncode == 0, proc
        return proc.stdout

    def graph(*args, error=None):
        output = run(BIN / ("runelle2-graph" + SUFFIX), "--json", *args, error=error)
        if error is None:
            return json.loads(output)

    def digest(path):
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()

    project = work / ("data (x)" if WIN else "data (é)")
    project.mkdir()
    base = project / "base source.runelle"
    mid = project / "mid.runelle"
    app = project / "app.runelle"
    manifest = project / "runelle2.json"
    output = "build/my app" + SUFFIX
    exe = project / output

    def source(addend, abi=False):
        base.write_text(
            "module base\nexport fn adjust(x: i64) -> i64 { return x * 2i64 + "
            + str(addend) + "i64 }\n"
            + ("export fn extra() -> i64 { return 1i64 }\n" if abi else "")
        )

    source(5)
    mid.write_text("module mid\nimport base\n"
                   "export fn calc(x: i64) -> i64 { return adjust(x) + x + 10i64 }\n")
    app.write_text("program\nimport mid\nextern fn r6_print_i64(n: i64) -> i64\n"
                   "fn main() -> i64 { r6_print_i64(calc(5i64)) return 0i64 }\n")
    modules = {"app": {"src": app.name, "deps": ["mid"]},
               "mid": {"src": mid.name, "deps": ["base"]},
               "base": {"src": base.name}}
    manifest.write_text(json.dumps({"modules": modules, "entry": "app", "out": output}))
    cold = graph("--project", project)
    assert cold["target"] == TARGET
    assert cold["order"] == cold["compiled"] == ["base", "mid", "app"]
    assert cold["relinked"] and run(exe) == "30\n"
    cache = Path(cold["cacheFile"])
    saved = json.loads(cache.read_text())
    assert saved["compiler_sha256"] == digest(COMPILER)
    assert saved["link"]["runtime_sha256"] == digest(BIN / "runtime-stage6-vheap.o")
    assert saved["modules"]["base"]["source_sha256"] == digest(base)
    rmi = Path(cold["rmis"]["base"])
    rmi_hash = rmi.read_text().splitlines()[1].split()[1]
    assert saved["modules"]["mid"]["dep_rmi_hashes"] == {"base": rmi_hash}
    assert saved["modules"]["app"]["dep_rmi_hashes"]["base"] == rmi_hash
    cli = BIN / ("runelle2" + SUFFIX)
    if not cli.exists():
        cli = BIN / ("runelle2-cli" + SUFFIX)
    assert run(cli, "rmi-hash", rmi).strip() == rmi_hash
    before = digest(cache)
    noop = json.loads(run(cli, "build-graph", "--json", "-m", manifest))
    assert not noop["compiled"] and not noop["relinked"] and noop["skipped"] == cold["order"]
    assert digest(cache) == before
    source(50)
    body = graph(project)
    assert body["compiled"] == ["base"] and not body["modules"]["base"]["rmi_changed"]
    assert body["relinked"] and run(exe) == "75\n"
    source(100, True)
    abi = graph(manifest)
    assert abi["compiled"] == cold["order"] and abi["modules"]["base"]["rmi_changed"]
    assert abi["relinked"] and run(exe) == "125\n"

    # Keep the RMI header intact while damaging declarations, then damage
    # object bytes and linked bytes independently. No damaged file is run.
    initial = digest(exe)
    original = rmi.read_bytes()
    rmi.write_bytes(original + b"junk")
    assert graph(project)["compiled"] == ["base"] and rmi.read_bytes() == original
    obj = Path(cold["objects"]["mid"])
    obj.write_bytes(b"junk")
    assert graph(project)["compiled"] == ["mid"]
    exe.write_bytes(b"junk")
    repaired = graph(project)
    assert not repaired["compiled"] and repaired["relinked"]
    assert run(exe) == "125\n"
    if not WIN and not MAC:
        assert digest(exe) == initial
    initial = digest(exe)
    before = digest(cache)
    base.write_text("module base\nexport fn\n")
    graph(project, error="Compilation of base failed")
    assert digest(cache) == before and digest(exe) == initial and rmi.read_bytes() == original
    source(100, True)
    assert not graph(project)["compiled"]
    # A failed link must preserve the last good program and graph.
    source(107, True)
    graph(project, "--cc", "missing-linker", error="Linking ")
    assert digest(cache) == before and digest(exe) == initial
    source(100, True)
    assert graph(project)["compiled"] == ["base"]
    cache.write_text("{")
    assert graph(project)["compiled"] == cold["order"]
    graph(project, "-o", base, error="Conflicting output")
    graph("--module", "../a=a", error="Invalid module name")
    graph("--module", "m=a.runelle:missing", error="unknown module")
    graph("--module", "m=a.runelle:b", "--module", "b=b.runelle:m", error="m -> b -> m")
    graph("--module", "m=a", "--module", "m=b", error="Duplicate")
    graph("-p", project, "--target", "nope", error="Unsupported target")
    graph("-p", project, "--entry", "missing", error="Unknown entry")
    graph("--module", "bad=x.runelle", error="Missing or non-regular file")

    # Switch manifest representation and exercise explicit cross-target flags.
    listing = [dict(name=k, **v) for k, v in modules.items()]
    manifest.write_text(json.dumps({"modules": listing, "entry": "app", "out": output}))
    assert not graph(project)["compiled"]
    for target, offset, magic in [("x64-elf", 18, b"\x3e\x00"),
                                  ("win64-coff", 0, b"\x64\x86"),
                                  ("arm64-elf", 18, b"\xb7\x00"),
                                  ("arm64-macho", 0, b"\xcf\xfa\xed\xfe")]:
        args = ["--module", f"mid={mid}:base", "--module", f"base={base}",
                "--cache-dir", project / "objects", "--target", target,
                "--rc6", COMPILER, "--compile-only"]
        result = graph(*args)
        assert result["compiled"] == ["base", "mid"] and not result["relinked"]
        data = Path(result["objects"]["mid"]).read_bytes()
        assert data[offset:offset+len(magic)] == magic
        assert graph(*args)["skipped"] == ["base", "mid"]

    if len(sys.argv) == 4:
        env["RUNELLE_RT4"] = str(Path(sys.argv[3]).resolve())
        compiler = Path(sys.argv[2]).resolve()
        legacy = work / "compat.runelle"
        legacy.write_text("fn main() -> Int { write(52) write(50) write(10) return 0 }\n")
        args = ["--module", f"app={legacy}", "--entry", "app", "--stage4-compat",
                "--rc4", compiler, "-o", "legacy"]
        assert graph(*args)["relinked"] and run(work / "legacy") == "42\n"
        assert not graph(*args)["relinked"]
        print("Stage-4 explicit compatibility passed")
    print("Node-free graph checks passed: incremental, deterministic, errors and four targets")
