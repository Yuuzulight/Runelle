"""Exercise runelle2-graph-core with #385 streams. Pass the installed bin dir."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("assertions required")

tools = Path(sys.argv[1]).resolve()
suffix = ".exe" if os.name == "nt" else ""
compiler = tools / ("rc6_3" + suffix)
core = tools / ("runelle2-graph-core" + suffix)
env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ}
env["PATH"] = ""

with tempfile.TemporaryDirectory(prefix="graph snapshots ") as folder:
    root = Path(folder)

    def run(*args, error=None):
        proc = subprocess.run(args, cwd=root, env=env, capture_output=True,
                              timeout=15, text=True)
        if error is None:
            assert proc.returncode == 0 and proc.stderr == "", proc
        else:
            assert proc.returncode == 1 and error in proc.stderr, proc
            assert "leaked handle" not in proc.stderr and not proc.stdout, proc
        return proc.stdout.splitlines()

    def emit(name, delta, extra=""):
        source = root / (name + ".runelle")
        rmi = source.with_suffix(".rmi")
        source.write_bytes(("module base\n"
                            f"export fn inc(x:i64) -> i64 {{ return x + {delta}i64 }}\n"
                            + extra).encode())
        run(compiler, source, "--lib", "--emit-rmi", rmi, "-o", source.with_suffix(".o"))
        return source, rmi

    old_src, old = emit("old version", 1)
    body_src, body = emit("body", 7)
    _, abi = emit("new ABI", 7, "export fn more() -> i64 { return 42i64 }\n")
    assert old.read_bytes() == body.read_bytes() != abi.read_bytes()
    assert "runelle2-graph-core" in run(core, "--help")[0]
    assert "runelle2-graph-core" in run(core, "--version")[0]
    graph = ["--module", "app", old, old, "--dep", "left", "--dep", "right",
             "--module", "right", old, old, "--dep", "base",
             "--module", "side", old, old,
             "--module", "left", old, old, "--dep", "base", "--module", "base"]
    noop = ["skip " + m for m in ("base", "left", "right", "app", "side")]
    changed = ["compile base", "compile left", "compile right", "compile app", "skip side"]
    assert run(core, *graph, old, old, "--sources", old_src, old_src) == noop
    assert run(core, *graph, old, body, "--sources", old_src, body_src) == ["compile base", *noop[1:]]
    assert run(core, *graph, old, abi) == changed
    assert run(core, *graph, "-", old) == changed
    assert run(core, *graph, old, abi) == changed
    # No file should be opened before graph validation. Here both paths are missing.
    run(core, "--module", "a", "a", "b", "--dep", "b", error="unknown module")
    run(core, "--module", "a", "a", "b", "--dep", "a", error="cycle")
    run(core, "--module", "a", "a", "b", "--module", "a", "a", "b", error="duplicate")
    run(core, *graph, old, "absent", error="unreadable")
    run(core, *graph, old, root, error="unreadable")
    broken = root / "broken"
    data = old.read_bytes()
    for bad in (data[:-1], data.replace(b"inc", b"rec"), data.replace(b"HASH", b"hash"), b""):
        broken.write_bytes(bad)
        run(core, *graph, broken, old, error="invalid RMI1")
        run(core, *graph, old, broken, error="invalid RMI1")
    # A late failure must not leave any partial plan on stdout.
    run(core, "--module", "ok", old, old, "--module", "bad", old, broken, error="invalid RMI1")
    chain = []
    for i in range(128):
        chain.extend(["--module", str(i), old, old])
        if i < 127:
            chain.extend(["--dep", str(i+1)])
    assert run(core, *chain) == ["skip " + str(i) for i in reversed(range(128))]
    run(core, *chain, "--module", "extra", old, old, error="module limit")
    run(core, "--module", "x", old, old, *(["--dep", "x"] * 1025), error="edge limit")
    big = root / "large source"
    big.write_bytes(bytes(1048576))
    assert run(core, *graph, old, old, "--sources", big, big) == noop
    big.write_bytes(bytes(1048577))
    run(core, *graph, old, old, "--sources", old_src, big, error="oversized source")
    run(core, *graph, old, big, error="oversized RMI1")
    assert old.read_bytes() == data
    print("Stage-6 graph core passed: real RMI1, diamond and chain, integrity, stream bounds")
