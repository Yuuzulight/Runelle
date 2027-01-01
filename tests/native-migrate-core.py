"""Compare a compiled Runelle migration preview with the full native migrator.

Usage: python3 tests/native-migrate-core.py CORE_BINARY FULL_BINARY
Optional --parity compares the JavaScript reference in a separate process.
Optional --compiler RC6_3 compiles a migrated source for Linux x64.
"""
import argparse
from pathlib import Path
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

REFERENCE = Path(__file__).resolve().parents[1] / "tools/stage6/migrate-v2.js"
SOURCE = b"program\nfn main() -> Int {\n  let mut x: Int = 0i64\n  set x = 42i64\n  return x\n}\n"
SPELL = b"spell\naspect Result { Good(Int), Bad }\nart id(x: Int) -> Int { ward x >= 0i64\nreturn x }\n"
MULTILINE = b'let s = "line 1\r\nInt r4_get set x = 1\n// literal" + r4_alloc(0)'
# Keep the independent fixture usable without a checkout in the installed prefix.
RENAMES = """alloc realloc free len copy get8 set8 get32 set32 get put print_h
eprint_h read write argc argv env file_read file_write file_exists mkdir clock_ms
sleep_ms proc_run thread_spawn thread_join thread_cpu_count thread_yield atomic_new
atomic_load atomic_store atomic_add atomic_cas atomic_free mutex_new mutex_lock
mutex_unlock mutex_free chan_new chan_send chan_recv chan_close chan_free""".split()
FIXTURES = [
    b"", SOURCE, SPELL,
    ("\n".join("r4_" + name + "()" for name in RENAMES)).encode(),
    b"r4_str_lit() + r4_i64_add() + r4_f32_mul() + r4_undefined()",
    b"obj. /* comment */ Int + obj.\nr4_free() + obj.set x = 2 + obj.aspect X {}",
    b"set /* note */ acc = Int\nset acc == 1\nset acc => 0\nset\nx = 1\nset x != v",
    b"aspect T<T> {} aspect Call(arg: Int) aspect A << 1 aspect A <= 9",
    b"0x10Int + 4.2Int + 4r4Get + Int_A + r4_get8f + xInt",
    b'//@needs clock\r\n"r4_get Int \\" set x = 1" + r4_clock_ms()\r\n',
    b"'r4_get' + '\\'' + /* r4_put Int\n */ r4_put(1)",
    "/* 雪 */ set x = r4_get(2) // 😀 Int\r\n".encode(),
    b"//" + b"a" * 65530 + b"\nset name = r4_get32(x,0)",
    b"//" + b"x" * 65533 + "😀".encode() + b"\r\nInt",
    MULTILINE,
]


def exercise(root, core, native, reference, compiler):
    source = root / "source with spaces.runelle"
    copy = root / "native-copy.runelle"
    empty_env = {"PATH": str(root / "empty-bin")}
    if os.name == "nt":
        empty_env["SystemRoot"] = os.environ["SystemRoot"]

    def run(*args, status=0):
        p = subprocess.run(args, cwd=root, env=empty_env, capture_output=True, timeout=30)
        assert p.returncode == status, (args, p.returncode, p.stderr[:400])
        return p

    writes = sys.platform in ("linux", "darwin")
    assert b"--write" in run(core, "--help").stdout
    assert b"2.0.0-stage6" in run(core, "--version").stdout
    for data in FIXTURES:
        source.write_bytes(data)
        before = source.stat().st_mtime_ns
        preview = run(core, "--to-stage6", source)
        assert source.read_bytes() == data and source.stat().st_mtime_ns == before
        repeated = run(core, "--no-review-comments", source)
        assert repeated.stdout == preview.stdout and repeated.stderr == preview.stderr
        status = int(data != preview.stdout)
        checked = run(core, "--check", source, status=status)
        assert not checked.stdout and checked.stderr == preview.stderr
        for cmd in ([native], [reference, REFERENCE] if reference and data != MULTILINE else []):
            if not cmd:
                continue
            copy.write_bytes(data)
            if os.name == "nt":
                # The full C++ migrator refuses --write on Windows.
                report = run(*cmd, "--check", "--json", "--no-review-comments", copy, status=status)
            else:
                report = run(*cmd, "--write", "--json", "--no-review-comments", copy)
                assert preview.stdout == copy.read_bytes(), (data[:80], preview.stdout[:80])
            details = json.loads(report.stdout)
            assert details["changed"] == bool(status)
            symbols = [n["symbol"] for n in details["files"][0]["reviewNotes"]]
            assert re.findall(r"REVIEW \[(\w+)\]", preview.stderr.decode()) == symbols
        if data == MULTILINE:
            assert preview.stdout == data.replace(b"r4_alloc", b"r6_alloc")
        if data == SPELL:
            assert preview.stdout == data.replace(b"aspect", b"element").replace(b"Int", b"i64")
        if data == SOURCE:
            assert preview.stdout == data.replace(b"Int", b"i64").replace(b"set x", b"x")
            if compiler:
                migrated = root / "sample.runelle"
                migrated.write_bytes(preview.stdout)
                obj = root / "sample.o"
                run(compiler, migrated, "-o", obj)
                assert obj.read_bytes().startswith(b"\x7fELF")
        copy.write_bytes(data)
        if writes:
            copy.chmod(0o751)
            written = run(core, "--to-stage6", "--write", copy)
            assert not written.stdout and written.stderr == preview.stderr
            assert copy.read_bytes() == preview.stdout and copy.stat().st_mode & 0o777 == 0o751
            committed = copy.stat()
            assert not run(core, "-w", copy).stdout
            assert copy.stat().st_ino == committed.st_ino
            assert copy.stat().st_mtime_ns == committed.st_mtime_ns
        else:
            assert not run(core, "--write", copy, status=2).stdout
            assert copy.read_bytes() == data
            copy.write_bytes(preview.stdout)
        assert run(core, copy).stdout == preview.stdout
        assert not run(core, "--check", copy).stdout

    for args in ([], [source, source], ["-w", source, "--check"], ["--check", "--write", source],
                 ["--write", source, copy], ["--write", root], ["-w"],
                 ["--json", source], [root], [root / "missing.runelle"]):
        p = run(core, *args, status=2)
        assert not p.stdout and p.stderr and source.read_bytes() == MULTILINE
    for malformed in (b"\xff", b"\xe2\x82", b"\xc0\x80", b"\xed\xa0\x80", b"\xf4\x90\x80\x80"):
        source.write_bytes(b"Int\n//" + malformed)
        p = run(core, source, status=2)
        assert not p.stdout and b"UTF-8" in p.stderr
        assert not run(core, "--write", source, status=2).stdout
        assert source.read_bytes() == b"Int\n//" + malformed
    with source.open("wb") as f:
        f.write(b"//")
        f.truncate(16 << 20)
    assert not run(core, "--check", source).stdout
    with source.open("ab") as f:
        f.write(b"X")
    p = run(core, source, status=2)
    assert not p.stdout and b"16 MiB" in p.stderr
    assert not run(core, "--write", source, status=2).stdout
    assert source.stat().st_size == (16 << 20) + 1
    if writes:
        # A valid source exactly at the limit must not become uncheckable.
        with source.open("wb") as f:
            f.write(b"aspect A {} //")
            f.truncate(16 << 20)
        original = source.read_bytes()
        p = run(core, "--write", source, status=2)
        assert not p.stdout and b"16 MiB" in p.stderr and source.read_bytes() == original

        link = root / "link"
        link.symlink_to(source)
        alias = root / "alias"
        alias.symlink_to(root, target_is_directory=True)
        for payload in (SOURCE, b"already_migrated"):
            source.write_bytes(payload)
            for unsafe in (link, alias / source.name):
                assert not run(core, "-w", unsafe, status=2).stdout
                assert source.read_bytes() == payload and link.is_symlink()
            hard = root / "hard"
            os.link(source, hard)
            assert not run(core, "-w", source, status=2).stdout
            assert hard.read_bytes() == source.read_bytes() == payload
            hard.unlink()
        source.write_bytes(SOURCE)
        source.chmod(0o4755)
        assert not run(core, "-w", source, status=2).stdout
        assert source.read_bytes() == SOURCE
        source.chmod(0o600)
        child = root / "inner"
        child.mkdir()
        assert not run(core, "--write", child / ".." / source.name, status=2).stdout
        assert source.read_bytes() == SOURCE
        if hasattr(os, "setxattr"):
            try:
                os.setxattr(source, "user.migration", b"keep")
            except OSError:
                pass  # The temporary filesystem may not support user attributes.
            else:
                assert not run(core, "--write", source, status=2).stdout
                assert source.read_bytes() == SOURCE
                assert os.getxattr(source, "user.migration") == b"keep"
                os.removexattr(source, "user.migration")
        fifo = root / "pipe"
        os.mkfifo(fifo)
        assert not run(core, "-w", fifo, status=2).stdout
        # A successful write through a relative filename is directly checkable.
        assert not run(core, "--write", source.name).stdout
        assert not run(core, "--check", source.name).stdout
        if compiler:
            run(compiler, source, "-o", root / "written.o")
            assert (root / "written.o").read_bytes().startswith(b"\x7fELF")

        # Review messages occur after the snapshot and before replacement.
        # Fill the stderr pipe so edits land before transformation completes.
        noisy = b"r4_get(0)\n" * 16384
        source.write_bytes(noisy)
        names = set(root.iterdir())
        with subprocess.Popen([core, "--write", source], cwd=root, env=empty_env,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            assert proc.stderr.readline().startswith(b"REVIEW [r4_get]")
            source.chmod(0o640)
            stdout, stderr = proc.communicate(timeout=30)
            assert proc.returncode == 2 and not stdout and b"replacement failed" in stderr
        assert source.read_bytes() == noisy and source.stat().st_mode & 0o777 == 0o640
        assert set(root.iterdir()) == names
        print("PASS guarded writes, no-op replay, input/output limits, unsafe paths and metadata drift")
    print(f"PASS Runelle migration core: {len(FIXTURES)} previews, {len(RENAMES)} runtime renames, "
          "read-only checks, lexical protection, invalid input and idempotence")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("core", type=Path)
    parser.add_argument("native", type=Path)
    parser.add_argument("--parity", action="store_true")
    parser.add_argument("--compiler", type=Path)
    args = parser.parse_args()
    node = shutil.which("node") if args.parity else None
    if args.parity and not node:
        parser.error("--parity requires Node only for the JS reference")
    with tempfile.TemporaryDirectory(prefix="runelle core ") as temp:
        exercise(Path(temp).resolve(), args.core.resolve(), args.native.resolve(),
                 node, args.compiler.resolve() if args.compiler else None)
