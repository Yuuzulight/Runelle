"""Reproducible cold-process and clean single-file build microbenchmark."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import random
import shutil
import statistics
import struct
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
EXPECTED = 65287
SEED = 20261229

def command(args, cwd=ROOT):
    start = time.perf_counter_ns()
    completed = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, timeout=60)
    elapsed = (time.perf_counter_ns() - start) / 1_000_000
    if completed.returncode != 0:
        raise RuntimeError(f"{args!r} exit={completed.returncode}: {completed.stderr!r} {completed.stdout!r}")
    return elapsed, completed.stdout, completed.stderr

def checked_run(arm, args, cwd):
    duration, out, err = command(args, cwd=cwd)
    if arm == "runelle-native":
        result = struct.unpack("<q", out)[0] if len(out) == 8 else None
    else:
        # Exact normalized integer; no extra output or extra lines tolerated.
        result = int(out.strip()) if out.strip() == str(EXPECTED).encode() else None
    if result != EXPECTED:
        raise AssertionError(f"{arm}: expected {EXPECTED}, got {out!r}; stderr={err!r}")
    return duration

def discover_msvc():
    link = shutil.which("link.exe")
    lib = next((Path(p) / "kernel32.lib" for p in os.environ.get("LIB", "").split(os.pathsep)
                if (Path(p) / "kernel32.lib").is_file()), None)
    if not link or not lib or not shutil.which("cl.exe"):
        raise RuntimeError("Run from x64 MSVC Developer Command Prompt")
    os.environ["RUNELLE_LINK"] = link
    os.environ["RUNELLE_KERNEL32"] = str(lib)
    return link, str(lib)

def metadata(cmd):
    p = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
    return p.stdout.decode("utf-8", errors="replace").strip()

def build_plan(arm, directory):
    out = directory / ("loop.wasm" if arm == "runelle-wasm" else "loop.exe")
    runelle = HERE / "checked-loop.runelle"
    if arm in {"runelle-native", "runelle-wasm"}:
        mode = "native" if arm == "runelle-native" else "wasm"
        build = ["node", str(HERE / "build-runelle.js"), mode, str(runelle), str(out)]
    elif arm == "c-msvc":
        build = ["cl.exe", "/nologo", "/O2", "/W4", "/WX", "/TC",
                 str(HERE / "checked-loop.c"), "/Fo" + str(directory / "loop.obj"),
                 "/Fe" + str(out)]
    elif arm == "rust":
        build = ["rustc", "--edition=2021", "-Copt-level=3", "-Coverflow-checks=yes",
                 str(HERE / "checked-loop.rs"), "-o", str(out)]
    else:
        raise ValueError(arm)
    run = ["wasmtime", "run", "--invoke", "execute", str(out)] if arm == "runelle-wasm" else [str(out)]
    return build, run

def distribution(xs):
    ordered = sorted(xs)
    return {"n": len(xs), "median_ms": statistics.median(xs),
            "p95_ms": ordered[math.ceil(0.95 * len(xs)) - 1],
            "min_ms": ordered[0], "max_ms": ordered[-1], "samples_ms": xs}

def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--trials", type=int, default=15)
    parser.add_argument("--build-trials", type=int, default=5)
    parser.add_argument("--output", type=Path, default=ROOT / "benchmark-results.json")
    args = parser.parse_args()
    if not 10 <= args.trials <= 40 or not 3 <= args.build_trials <= 10:
        parser.error("trials 10..40; build trials 3..10")
    if sys.platform != "win32" or platform.machine().upper() not in {"AMD64", "X86_64"}:
        raise RuntimeError("Use a Windows x64 runner")
    # Independent oracle alongside literal expected value.
    assert 7 + 3 * sum(range(256)) - sum(i // 3 for i in range(256, 512)) == EXPECTED
    link, sdk = discover_msvc()
    rng = random.Random(SEED)
    compiled = ["runelle-native", "runelle-wasm", "c-msvc", "rust"]
    scripts = {
        "python": [sys.executable, str(HERE / "checked-loop.py")],
        "node": ["node", str(HERE / "checked-loop.js")],
        "runelle-interpreter": ["node", str(ROOT / "cli.js"), "run", str(HERE / "checked-loop.runelle")],
    }
    builds = {arm: [] for arm in compiled}
    executed = {arm: [] for arm in compiled + list(scripts)}
    command_templates = {}
    correctness = 0
    with tempfile.TemporaryDirectory(prefix="runelle-benchmark-") as tmp:
        work = Path(tmp)
        runners = {}
        # One untimed preflight build and correctness gate per AOT arm.
        for arm in compiled:
            d = work / ("initial-" + arm)
            d.mkdir()
            build, run = build_plan(arm, d)
            command(build, cwd=d)
            runners[arm] = (run, d)
            command_templates[arm] = {"build": build, "run": run}
        runners.update({arm: (cmd, ROOT) for arm, cmd in scripts.items()})
        command_templates.update({arm: {"run": cmd} for arm, cmd in scripts.items()})
        # Untimed preflight processes; every subsequent trial is also checked.
        for arm, (cmd, cwd) in runners.items():
            checked_run(arm, cmd, cwd)
            correctness += 1
        # Fresh process each time. Interleave by deterministic shuffled rounds.
        for _ in range(args.trials):
            order = list(runners)
            rng.shuffle(order)
            for arm in order:
                cmd, cwd = runners[arm]
                executed[arm].append(checked_run(arm, cmd, cwd))
                correctness += 1
        # Clean output directory per trial; no build caches or old objects.
        # Execute and check each newly built artifact outside the build timing.
        for trial in range(args.build_trials):
            order = compiled[:]
            rng.shuffle(order)
            for arm in order:
                d = work / f"build-{trial}-{arm}"
                d.mkdir()
                build, run = build_plan(arm, d)
                elapsed, _, _ = command(build, cwd=d)
                builds[arm].append(elapsed)
                checked_run(arm, run, d)
                correctness += 1
    result = {
        "protocol": "windows-checked-loop-v1", "expected": EXPECTED,
        "host": {"os": platform.platform(), "arch": platform.machine(),
                 "cpu": metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                 "logical_cpu_count": os.cpu_count(),
                 "runner_image": os.environ.get("ImageOS"), "image_version": os.environ.get("ImageVersion"),
                 "runner": os.environ.get("RUNNER_NAME")},
        "toolchains": {"python": sys.version, "node": metadata(["node","--version"]),
                       "rust": metadata(["rustc","--version","--verbose"]),
                       "wasmtime": metadata(["wasmtime","--version"]),
                       "msvc": metadata(["cl.exe","/Bv"]), "link": link, "kernel32": sdk},
        "git": metadata(["git","rev-parse","HEAD"]),
        "source_sha256": {p.name: sha256(p) for p in sorted(HERE.glob("checked-loop.*"))},
        "random_seed": SEED, "correctness_checks": correctness, "commands": command_templates,
        "execution": {arm: distribution(xs) for arm, xs in executed.items()},
        "build": {arm: distribution(xs) for arm, xs in builds.items()},
        "limitations": [
            "Hosted runner and OS filesystem caches are not isolated or flushed.",
            "Fresh process end-to-end launch, startup, tiny checked integer workload, and output; not sustained throughput.",
            "Native Runelle uses its eight-byte signed little-endian stdout ABI; other arms emit decimal text.",
            "Runelle enforces a fuel budget; other arms implement checked arithmetic for the fixed workload, not the full language semantics.",
            "Compiler optimization and runtime startup differ naturally; constant-folding is possible for this fixed-input workload.",
            "No peak memory claim: child-process peak working set is not measured in this harness.",
            "Windows-only protocol; the original macOS w4-checked-int fixture is not available in this repository."
        ]
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    summary = ["# Runelle Windows x64 benchmark", "", f"Correctness checks: {correctness}/{correctness}; expected result {EXPECTED}.",
               "", "| Arm | Cold execution median ms | p95 ms | Clean build median ms | p95 ms |",
               "|---|---:|---:|---:|---:|"]
    for arm, values in result["execution"].items():
        b = result["build"].get(arm)
        summary.append(f"| {arm} | {values['median_ms']:.3f} | {values['p95_ms']:.3f} | " +
                       (f"{b['median_ms']:.3f} | {b['p95_ms']:.3f} |" if b else "— | — |"))
    summary.extend(["", "Fresh-process VM microbenchmark; not disk-cold, not sustained throughput, and not a macOS comparison. Raw observations and toolchains in benchmark-results.json."])
    report = "\n".join(summary) + "\n"
    print(report)
    print("BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("BENCHMARK_JSON_END")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(report)

if __name__ == "__main__":
    main()
