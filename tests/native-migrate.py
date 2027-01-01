"""Offline Stage-6 migration CLI tests. --parity also invokes the JS reference."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "tools/stage6/migrate-v2.js"
LEGACY = """program
//@needs heap, io
// Int r4_get r4_put r4_free set x = 4
/* Int
   r4_alloc */
aspect Status { Ready(v: Int), Failed(code: Int) }
fn work(n: Int) -> Int {
  let text = "😀 Int r4_put" + r4_get(0)
  let tag = 'r4_put'
  obj.Int = obj.r4_get + obj.set
  set acc = r4_clock_ms() + r4_thread_cpu_count()
  r4_put(0, acc)
  return acc
}
""".replace("\n", "\r\n").encode()


def preview(binary, root):
    """Read-only smoke test, including Windows paths without symlinks or chmod."""
    target = root / "legacy file.runelle"
    target.write_bytes(LEGACY)
    before = target.stat()
    for flags, status in ((["--dry-run"], 0), (["--check", "--json"], 1)):
        result = subprocess.run([binary, *flags, target.name], cwd=root,
                                capture_output=True, timeout=10)
        assert result.returncode == status, result
        if "--json" in flags:
            data = json.loads(result.stdout)
            assert not data["ok"] and data["totalChanges"] == 10
            assert data["totalReviewNotes"] == 3
        else:
            assert b"WOULD MIGRATE" in result.stdout and b"r6_sget" in result.stdout
            assert b"[r4_get]" in result.stderr
        assert target.read_bytes() == LEGACY and target.stat().st_mtime_ns == before.st_mtime_ns
    print("PASS migration preview and JSON check")


def check(binary, root, compiler):
    # Native process has no access to Node, compilers or other tools via PATH.
    def run(*args, status=0):
        p = subprocess.run([binary, *args], cwd=root, env={"PATH": str(root / "empty")},
                           capture_output=True, timeout=5)
        assert p.returncode == status, (args, p.returncode, p.stdout, p.stderr)
        return p

    assert b"runelle2-migrate" in run("--help").stdout
    run(status=2)
    run("--check", "--write", ".", status=2)
    run("--unknown", status=2)
    run("missing", status=2)
    app = root / "with spaces"
    app.mkdir()
    src = app / 'a"legacy.runelle'
    src.write_bytes(LEGACY)
    src.chmod(0o751)
    unchanged = app / "ready.runelle"
    unchanged.write_bytes(b"program\nreturn 0\n")
    original = unchanged.stat()
    for name in (".git", ".runelle-cache", ".runelle", "node_modules", "target"):
        (app / name).mkdir()
        (app / name / "old.runelle").write_text("Int")
    (app / "notes.txt").write_text("Int")
    (app / "ignored.runelle").symlink_to(src)
    dry = run(".", src)
    assert b"WOULD MIGRATE " in dry.stdout and b"--- a/" in dry.stdout
    assert b"REVIEW " in dry.stderr and b"[r4_get]" in dry.stderr
    assert dry.stdout == run("--dry-run", ".").stdout
    before = run("--check", "--json", "--to-stage6", ".", status=1)
    assert before.stdout == run("--check", "--json", ".", status=1).stdout
    data = json.loads(before.stdout)
    assert not before.stderr and not data["ok"] and data["changed"]
    assert len(data["files"]) == 2 and data["totalReviewNotes"] == 3
    assert data["totalChanges"] == 10, data
    note = data["files"][0]["reviewNotes"][0]
    prefix = LEGACY.decode().splitlines()[7].split("+")[0] + "+ "
    assert note["line"] == 8 and note["col"] == 1 + len(prefix.encode("utf-16-le")) // 2
    assert src.read_bytes() == LEGACY
    assert b"MIGRATED " in run("--write", ".").stdout
    after = src.read_bytes()
    assert src.stat().st_mode & 0o777 == 0o751
    assert unchanged.stat().st_ino == original.st_ino
    assert unchanged.stat().st_mtime_ns == original.st_mtime_ns
    assert (app / "notes.txt").read_bytes() == b"Int"
    assert all(f.read_bytes() == b"Int" for f in app.glob("*/old.runelle"))
    assert after.count(b"// REVIEW(stage6):") == 3
    assert b"\n" not in after.replace(b"\r\n", b"")
    for literal in ("//@needs heap, io", "/* Int\r\n   r4_alloc */", '"😀 Int r4_put"',
                    "'r4_put'", "obj.Int = obj.r4_get + obj.set", "element Status",
                    "Ready(v: i64)", "acc = r6_clock_ns() + r6_cpu_count()", "r6_sput(0, acc)"):
        assert literal.encode() in after
    assert json.loads(run("--check", "--json", ".").stdout)["totalChanges"] == 0
    run("-w", ".")
    assert src.read_bytes() == after

    unresolved = root / "unresolved.runelle"
    unresolved.write_bytes(b"r4_i64_x() + r4_f32_y() + r4_i64_x()")
    clean = json.loads(run("--no-review-comments", "--check", "--json", unresolved).stdout)
    assert clean["totalReviewNotes"] == 3 and not clean["changed"]
    run("-w", unresolved)
    marked = unresolved.read_bytes()
    assert marked.count(b"// REVIEW(stage6):") == 2 and not marked.endswith(b"\n")
    run("--check", unresolved)
    run("-w", unresolved)
    assert unresolved.read_bytes() == marked

    protected = root / "protected.runelle"
    protected.write_bytes(b"/* Int\n r4_put */ r4_get(0)")
    p = run("-w", protected)
    assert b"[r4_get]" in p.stderr
    assert protected.read_bytes() == b"/* Int\n r4_put */ r6_sget(0)"

    target = root / "target.runelle"
    target.write_bytes(b"Int")
    link = root / "link.runelle"
    link.symlink_to(target)
    run("--write", link, status=2)
    assert link.is_symlink() and target.read_bytes() == b"Int"
    directory = root / "alias"
    directory.symlink_to(app, target_is_directory=True)
    run("--write", directory / src.name, status=2)
    malformed = root / "bad.runelle"
    for content in (b"Int\xff", b"Int\xe0\x80\x80", b"\xed\xa0\x80", b"\xf4\x90\x80\x80"):
        malformed.write_bytes(content)
        run("--write", target, malformed, status=2)
        assert malformed.read_bytes() == content and target.read_bytes() == b"Int"
    if hasattr(os, "setxattr"):
        try:
            os.setxattr(target, "user.migration", b"keep")
        except OSError:
            pass  # Filesystem does not provide user attributes.
        else:
            run("--write", target, status=2)
            assert target.read_bytes() == b"Int" and os.getxattr(target, "user.migration") == b"keep"
            os.removexattr(target, "user.migration")
    os.link(target, root / "hardlink")
    run("--write", target, status=2)
    assert target.read_bytes() == b"Int" and not list(root.rglob(".migrate-v2-*.tmp"))
    if compiler:
        sample = root / "sum.runelle"
        sample.write_text("program\nfn main() -> Int {\n  let mut x: Int = 0i64\n  set x = 42i64\n  return x\n}\n")
        run("--write", sample)
        run("--check", sample)
        obj = root / "sum.o"
        subprocess.run([compiler.resolve(), sample, "-o", obj], cwd=root,
                       env={"PATH": str(root / "empty")}, timeout=10, check=True)
        assert obj.read_bytes().startswith(b"\x7fELF")
        print("PASS migrated program compiled to ELF")
    print("PASS native Stage-6 migration, deterministic diagnostics, idempotence and safe writes")


def parity(binary, root):
    node = shutil.which("node")
    assert node, "--parity requires Node for the reference only"
    names = re.findall(r"^  (r4_\w+): 'r6_\w+',", REFERENCE.read_text(), re.M)
    assert len(names) >= 44
    symbols = names + ["r4_str_lit", "r4_f16_x", "r4_bf16_x", "r4_u64_x", "r4_other"]
    fixtures = [
        LEGACY,
        ("\n".join(name + "()" for name in symbols)).encode(),
        b"set   /* note */ x = Int\nset x == Int\nset x => Int\nset\nx = 3\n"
        b"aspect E<T> {}\naspect A(x: Int)\naspect name <= 1\n0x10Int 1.5Int",
        b'fn test() { return "r4_get \\" Int" /* r4_proc_run */ + r4_get(0) }',
    ]
    target = root / "legacy.runelle"
    for f in fixtures:
        for args in ([], ["--json", "--check"], ["--no-review-comments", "--write", "--json"],
                     ["--to-stage6", "--write"]):
            observations = []
            for cmd in ([node, REFERENCE], [binary]):
                target.write_bytes(f)
                proc = subprocess.run([*cmd, *args, target], cwd=root, timeout=10, capture_output=True)
                observations.append((proc.returncode, proc.stdout, proc.stderr, target.read_bytes()))
            assert observations[0] == observations[1], (args, observations)
    print(f"PASS Node reference parity across {len(names)} runtime renames and {len(fixtures)*4} CLI cases")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--compiler", type=Path, help="trusted Linux x64 rc6_3 for a migration smoke test")
    parser.add_argument("--preview-only", action="store_true", help="portable dry-run and check without writes")
    parser.add_argument("--parity", action="store_true")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="runelle migration ") as temp:
        if options.preview_only:
            if options.parity or options.compiler:
                parser.error("--preview-only excludes --compiler and --parity")
            preview(options.binary.resolve(), Path(temp).resolve())
        else:
            check(options.binary.resolve(), Path(temp).resolve(), options.compiler)
        if options.parity:
            parity(options.binary.resolve(), Path(temp).resolve())
