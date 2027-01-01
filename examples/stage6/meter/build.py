"""Build the replay meter using a trusted Stage-6 installation, Python 3.10+."""
import argparse
import hashlib
import json
import platform
import subprocess
from pathlib import Path

SRC = Path(__file__).resolve().parent
TARGETS = {("Linux", "x86_64"): "x64-elf", ("Linux", "aarch64"): "arm64-elf",
           ("Darwin", "arm64"): "arm64-macho", ("Windows", "amd64"): "win64-coff"}


def verify(root, files):
    """Detect drift after authentication of the kit and installation."""
    inventory = {}
    for line in (root / "SHA256SUMS").read_text("ascii").splitlines():
        digest, name = line.split("  ", 1)
        if name in inventory:
            raise ValueError(f"duplicate inventory entry {name}")
        inventory[name] = digest
    for name in files:
        path = root / name
        if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != inventory.get(name):
            raise ValueError(f"checksum mismatch for {path}")
    return inventory


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("backend", choices=["software", "dummy"])
    parser.add_argument("prefix", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--kit", type=Path)
    parser.add_argument("--include", type=Path)
    parser.add_argument("--reject-second", action="store_true", help="test queue failure")
    parser.add_argument("--sanitize", action="store_true", help="instrument SDL bridge")
    args = parser.parse_args()
    target = TARGETS.get((platform.system(), platform.machine().lower()))
    win = target == "win64-coff"
    compiler = "bin/rc6.exe" if win else "bin/rc6"
    runtime = "bin/runtime-stage6-vheap.o"
    canvas = "stdlib/stage6/canvas2d.runelle"
    marker = "bin/runelle2.target"
    prefix = args.prefix.resolve(strict=True)
    installed = verify(prefix, [compiler, runtime, canvas, marker])
    if not target or (prefix / marker).read_bytes() != target.encode("ascii"):
        parser.error("requires a native installation matching this host")

    dummy = args.backend == "dummy"
    if dummy:
        if target != "x64-elf" or not args.kit or not args.include:
            parser.error("dummy requires Linux x64, --kit and --include")
        kit = args.kit.resolve(strict=True)
        include = args.include.resolve(strict=True)
        if not (include / "SDL2/SDL.h").is_file():
            parser.error("expected SDL2/SDL.h in --include")
        session = kit / "examples/stage6/session"
        files = ["app.c", "app.h", "audio.c", "audio.h", "session.runelle"]
        sums = verify(kit, [compiler, canvas, "experiments/sdl2.h"] +
                      ["examples/stage6/session/" + f for f in files])
        manifest = json.loads((kit / "MANIFEST.json").read_text("utf8"))
        if manifest["target"] != "linux-x64" or any(
                installed[f] != sums[f] for f in (compiler, canvas)):
            parser.error("kit does not match installed compiler and canvas")
    elif args.kit or args.include or args.reject_second or args.sanitize:
        parser.error("SDL options require the dummy backend")

    out = args.output.resolve()
    out.mkdir()
    objects = [prefix / runtime]
    suffix = ".obj" if win else ".o"

    def run(*cmd):
        subprocess.run(cmd, cwd=out, check=True, timeout=60)

    def compile_unit(name, source, *imports):
        obj = name + suffix
        flags = [] if name == "meter" else ["--lib", "--emit-rmi", name + ".rmi"]
        for dep in imports:
            flags.extend(["--import-rmi", dep + ".rmi"])
        run(prefix / compiler, source, "--target", target, *flags, "-o", obj)
        objects.append(obj)

    compile_unit("canvas", prefix / canvas)
    link = []
    if dummy:
        compile_unit("session", session / "session.runelle")
        compile_unit("backend", SRC / "dummy.runelle", "session")
        if args.sanitize:
            link.extend(["-fsanitize=address,undefined", "-fno-omit-frame-pointer"])
        for source, flags in [
            (session / "app.c", ["-DSDL_CreateWindow=meter_window"]),
            (session / "audio.c", ["-DSDL_QueueAudio=meter_queue"]),
            (SRC / "replay.c", ["-DMETER_REJECT_SECOND"] if args.reject_second else []),
        ]:
            obj = source.stem + ".o"
            run("cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-O2",
                "-I" + str(include), *link, *flags, "-c", source, "-o", obj)
            objects.append(obj)
        link.append("-l:libSDL2-2.0.so.0")
    else:
        compile_unit("backend", SRC / "software.runelle")
    compile_unit("meter", SRC / "meter.runelle", "canvas", "backend")
    if win:
        run("link.exe", "/nologo", "/INCREMENTAL:NO", "/OUT:meter.exe", *objects, "kernel32.lib")
    else:
        if target.endswith("-elf"):
            link.extend(["-no-pie", "-Wl,-z,noexecstack"])
        run("cc", *objects, *link, "-o", "meter")


if __name__ == "__main__":
    main()
