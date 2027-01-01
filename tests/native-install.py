"""Exercise a Linux Stage-6 bundle with a private PATH containing no JS runtime."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def check(bundle, work):
    tools = work / "toolchain"
    tools.mkdir()
    for name in ("sh uname dirname mkdir mktemp mv install ln rm sha256sum cc c++ "
                 "as ld readelf nm").split():
        binary = shutil.which(name)
        assert binary, name
        (tools / name).symlink_to(Path(binary).resolve())
    env = {"PATH": str(tools), "TMPDIR": str(work), "LC_ALL": "C"}
    for name in ("node", "nodejs", "npm"):
        assert shutil.which(name, path=env["PATH"]) is None

    def invoke(*args, status=0, cwd=work):
        result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, timeout=120)
        assert result.returncode == status, (args, result.returncode, result.stdout, result.stderr)
        return result.stdout

    installer = bundle / "tools/stage6/install-native.sh"
    prefix = work / "new install"
    if "RUNELLE_RC6" in os.environ and not (bundle / "bin/rc6").exists():
        env["RUNELLE_RC6"] = str(Path(os.environ["RUNELLE_RC6"]).resolve())
    invoke("sh", installer, prefix)
    invoke("sh", installer, prefix, status=1)
    # Compile again with identical inputs, then move away from the build path.
    other = work / "repeat"
    invoke("sh", installer, other)
    first = (prefix / "SHA256SUMS").read_text().splitlines()
    second = (other / "SHA256SUMS").read_text().splitlines()
    assert first == second, set(first) ^ set(second)
    shutil.rmtree(other)
    env.pop("RUNELLE_RC6", None)
    stage = work / "relocated tools"
    prefix.rename(stage)
    binaries = stage / "bin"
    env["PATH"] = str(binaries) + os.pathsep + str(tools)
    invoke("sha256sum", "--quiet", "-c", "SHA256SUMS", cwd=stage)
    for exe in binaries.glob("runelle2*"):
        headers = invoke("readelf", "-lW", exe)
        stack = next(line for line in headers.splitlines() if b"GNU_STACK" in line)
        assert b" RW " in stack
        deps = invoke("readelf", "-d", exe)
        assert b"libnode" not in deps
        if exe.name not in {"runelle2-lsp", "runelle2-migrate", "runelle2-graph"}:
            assert deps.count(b"(NEEDED)") == 1 and b"[libc.so.6]" in deps
            assert b" r4_" not in invoke("nm", exe)
            assert b"2.0.0-stage6" in invoke(exe.name, "--version")

    # Calling by bare name must locate the installed compiler, even if
    # unrelated files with the same names are present in the project.
    (work / "rc6_3").write_bytes(b"not a compiler")
    (work / "runtime-stage6-vheap.o").write_bytes(b"not an object")
    # A project-local executable must not satisfy an absent optional registry.
    (work / "runelle2-registry").symlink_to("/bin/true")
    invoke("runelle2", "registry", "locked", status=1)
    assert b"registry" in invoke("runelle2", "--help")
    invoke("runelle2", "pkg", "init", "demo app", "hello")
    src = "demo app/src/main.runelle"
    invoke("runelle2-pkg", "lock", "demo app", src, "demo app/runelle.toml")
    invoke("runelle2-pkg", "verify", "demo app")
    invoke("runelle2", "check", src)
    assert invoke("runelle2", "run", src) == b"Hello from hello!\n"
    assert b"ok 1" in invoke("runelle2-test", src)
    assert b"ok 1" in invoke("runelle2", "test", src)
    assert invoke("runelle2", "eval", "-e", "2 * (3 + 18)") == b"42\n"
    math = stage / "stdlib/stage6/math.runelle"
    assert b"# Module `s6_math`" in invoke("runelle2", "doc", math)
    invoke("runelle2", "build", math, "--lib", "--emit-rmi", "math.rmi", "-o", "math.o")
    assert b"format: rmi1" in invoke("runelle2", "inspect", "math.rmi")
    assert invoke("runelle2", "rmi-hash", "math.rmi").strip()
    assert b"Usage" in invoke("runelle2", "migrate", "--help")
    invoke("runelle2", "build-graph", "--help")

    # Exercise the installed scalar C ABI in the relocated prefix.
    (work / "sum.runelle").write_text(
        "module math\nexport fn plus(x:i64,y:i64)->i64 { return x+y }\n")
    args = ["build", "sum.runelle", "--emit-cdylib", "libsum.so", "--emit-header", "sum.h"]
    for unsupported in ("-g", "-O0"):
        invoke("runelle2", *args, unsupported, status=1)
        assert not (work / "sum.h").exists() and not (work / "libsum.so").exists()
    invoke("runelle2", *args)
    (work / "caller.c").write_text("""
#include "sum.h"
#include <assert.h>
int main(void) {
    int64_t out = 0;
    assert(rn6_plus(20, 22, &out) == 0 && out == 42);
    assert(rn6_plus(INT64_MAX, 1, &out) == 3 && out == 42);
    return 0;
}
""")
    invoke("cc", "-std=c11", "caller.c", "./libsum.so", "-o", "caller")
    invoke(work / "caller")

    # Multiline string bytes, including CRLF and indentation, are semantic.
    source = work / "literal.runelle"
    literal = b'"  { art \\"\r\n  \r\n // fn  }  "'
    original = (b'program\r\nfn main() -> i64 {\r\nlet s: Handle = ' + literal
                + b'  \r\nreturn 0i64\r\n}\r\n')
    source.write_bytes(original)
    invoke("runelle2-fmt", "--check", source, status=1)
    formatted = invoke("runelle2", "fmt", source)
    assert literal in formatted and source.read_bytes() == original
    clean = work / "clean.runelle"
    clean.write_bytes(formatted)
    invoke("runelle2-fmt", "--check", clean)
    assert invoke("runelle2-fmt", clean) == formatted
    spell = work / "spell.runelle"
    spell.write_bytes(invoke("runelle2-fmt", "--to-spell", clean))
    assert invoke("runelle2-fmt", "--to-std", spell) == formatted
    for path in (source, clean, spell):
        invoke("runelle2", "build", path, "-o", str(path) + ".o")
    assert len({Path(str(p) + ".o").read_bytes() for p in (source, clean, spell)}) == 1
    for bad in (b'program {', b'program }', b'program /*', b'program "'):
        source.write_bytes(bad)
        assert not invoke("runelle2-fmt", source, status=1)
        assert source.read_bytes() == bad

    for name, arg in (("graph", binaries), ("migrate", binaries / "runelle2-migrate"),
                      ("lsp", binaries / "runelle2-lsp")):
        script = Path(__file__).resolve().with_name("native-" + name + ".py")
        extra = ["--compiler", binaries / "rc6_3"] if name == "migrate" else []
        invoke(sys.executable, "-I", script, arg, *extra)
    print("PASS native tool installation, reproducible rebuild, relocation and CLI fixtures")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="runelle-stage6-") as directory:
        check(Path(sys.argv[1]).resolve(), Path(directory))
