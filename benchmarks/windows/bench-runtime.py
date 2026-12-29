"""Dynamic-input Windows bootstrap-native vs C/Rust benchmark."""
import argparse
import json
import os
from pathlib import Path
import platform
import random
import struct
import subprocess
import sys
import tempfile
import time

from bench import HERE, ROOT, discover_msvc, distribution, metadata, sha256

MASK = 65535
SEEDS = [(123, 456), (65535, 1), (49321, 55555)]
SEED = 20261230
ARMS = ["runelle-bootstrap-native", "c-msvc", "rust"]

def oracle(n, x, y):
    # Independent matrix-power oracle. One iteration transforms the vector
    # by [[31, 1], [31, 18]] modulo 2**16.
    def mul(a, b):
        return tuple(tuple(sum(a[i][k] * b[k][j] for k in range(2)) & MASK
                           for j in range(2)) for i in range(2))
    m = ((31, 1), (31, 18))
    r = ((1, 0), (0, 1))
    while n:
        if n & 1:
            r = mul(r, m)
        m = mul(m, m)
        n >>= 1
    return struct.pack("<HH", (r[0][0]*x + r[0][1]*y) & MASK,
                       (r[1][0]*x + r[1][1]*y) & MASK)

def payload(n, x, y):
    return n.to_bytes(3, "little") + struct.pack("<HH", x, y)

def child(args, *, data=None, cwd=ROOT, expect=0):
    start = time.perf_counter_ns()
    result = subprocess.run(args, input=data, cwd=cwd, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=60)
    ms = (time.perf_counter_ns() - start) / 1_000_000
    if result.returncode != expect:
        raise RuntimeError(f"{args!r} exit {result.returncode} != {expect}: {result.stderr!r}, {result.stdout[:500]!r}")
    return ms, result.stdout

def build_toolchain(work, link, sdk, source_root=ROOT, source=HERE / "runtime-loop.runelle"):
    compiler = source_root / "bootstrap" / "compiler.runelle"
    compiler_bytes = compiler.read_bytes()
    pack = source_root / "bootstrap" / "runtime" / "package.ps1"
    def package(blob, exe):
        child(["pwsh", "-NoProfile", "-File", str(pack), "-Blob", str(blob), "-Out",
               str(exe), "-ToolDir", str(Path(link).parent), "-Kernel32", sdk])
    start = time.perf_counter_ns()
    seed_bin = work / "stage1.bin"
    seed_exe = work / "stage1.exe"
    child(["node", str(source_root / "bootstrap" / "seed.js"), str(compiler), str(seed_bin)])
    package(seed_bin, seed_exe)
    _, stage2 = child([str(seed_exe)], data=compiler_bytes)
    if not stage2: raise RuntimeError("empty stage2")
    stage2_bin = work / "stage2.bin"
    stage2_bin.write_bytes(stage2)
    stage2_exe = work / "stage2.exe"
    package(stage2_bin, stage2_exe)
    _, stage3 = child([str(stage2_exe)], data=compiler_bytes)
    if stage2 != stage3: raise RuntimeError("native bootstrap stage2 != stage3 raw blobs")
    stage3_bin = work / "stage3.bin"
    stage3_bin.write_bytes(stage3)
    stage3_exe = work / "stage3.exe"
    package(stage3_bin, stage3_exe)
    print("Bootstrap stage2 == stage3:", sha256(stage2_bin), flush=True)
    _, raw2 = child([str(stage2_exe)], data=source.read_bytes())
    _, raw3 = child([str(stage3_exe)], data=source.read_bytes())
    if not raw2 or raw2 != raw3: raise RuntimeError("dynamic fixture code differs across stages")
    fixture = work / "fixture.bin"
    fixture.write_bytes(raw3)
    runelle = work / "runelle.exe"
    package(fixture, runelle)
    elapsed = (time.perf_counter_ns() - start) / 1_000_000
    provenance = {
        "compiler_source_sha256": sha256(compiler),
        "stage2_blob_sha256": sha256(stage2_bin),
        "stage3_blob_sha256": sha256(stage3_bin),
        "stage2_stage3_raw_equal": True,
        "stage2_stage3_pe_equal": sha256(stage2_exe) == sha256(stage3_exe),
        "fixture_blob_sha256": sha256(fixture),
        "fixture_blob_bytes": fixture.stat().st_size,
        "fixture_stage2_stage3_raw_equal": True,
        "fixture_pe_sha256": sha256(runelle),
        "fixture_pe_bytes": runelle.stat().st_size,
        "stage2_blob_bytes": stage2_bin.stat().st_size,
        "stage3_blob_bytes": stage3_bin.stat().st_size,
        "bootstrap_plus_fixture_build_ms": elapsed,
        "note": "One-time setup recorded separately, not comparable with single-file C/Rust compile time."
    }
    return runelle, provenance

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--trials", type=int, default=7)
    parser.add_argument("--output", type=Path, default=ROOT / "runtime-benchmark-results.json")
    parser.add_argument("--services-output", type=Path, help="Run fixed cell-service pairs using the already-built baseline")
    args = parser.parse_args()
    if not 5 <= args.trials <= 30: parser.error("trials 5..30")
    if os.name != "nt" or platform.machine().upper() not in {"AMD64", "X86_64"}:
        raise RuntimeError("Requires Windows x64")
    # Check matrix oracle independently for multiple small loop counts.
    for initial_x, initial_y in SEEDS:
        x, y = initial_x, initial_y
        for n in range(101):
            if oracle(n, initial_x, initial_y) != struct.pack("<HH", x, y):
                raise AssertionError("oracle mismatch")
            x = (x * 31 + y) & MASK
            y = (y * 17 + x) & MASK
    assert len({oracle(10_000_000, x, y) for x, y in SEEDS}) == len(SEEDS)
    link, sdk = discover_msvc()
    rng = random.Random(SEED)
    counts = 0
    pilot = []
    checks = []
    with tempfile.TemporaryDirectory(prefix="runelle-runtime-bench-") as tmp:
        work = Path(tmp)
        exe, bootstrap = build_toolchain(work, link, sdk)
        cexe, rexe = work / "c.exe", work / "rust.exe"
        cc = ["cl.exe", "/nologo", "/O2", "/W4", "/WX", "/TC",
              str(HERE / "runtime-loop.c"), "/Fo" + str(work / "c.obj"), "/Fe" + str(cexe)]
        rc = ["rustc", "--edition=2021", "-Copt-level=3", "-Coverflow-checks=yes",
              str(HERE / "runtime-loop.rs"), "-o", str(rexe)]
        child(cc, cwd=work)
        child(rc, cwd=work)
        commands = {arm: [str(p)] for arm, p in zip(ARMS, (exe, cexe, rexe))}
        def check(arm, data, expected, status=0):
            nonlocal counts
            elapsed, out = child(commands[arm], data=data, cwd=work, expect=status)
            if out != expected:
                raise AssertionError(f"{arm}: input {data.hex()}, expected {expected.hex()} got {out.hex()}")
            counts += 1
            return elapsed
        # Bound the expensive diagnostic: first estimate with 100k loops, then
        # target <=500 ms in the slowest arm (shared count capped at 10 million).
        def pilot_size(n):
            data = payload(n, *SEEDS[0])
            expected = oracle(n, *SEEDS[0])
            times = {arm: check(arm, data, expected) for arm in ARMS}
            pilot.append({"iterations": n, "ms": times})
            return max(times.values())
        pilot_ms = pilot_size(100_000)
        large = min(10_000_000, max(1000, int(100_000 * 500 / max(pilot_ms, 1)) // 1000 * 1000))
        large_ms = pilot_size(large)
        if large_ms > 1000:
            large = max(1000, int(large * 500 / large_ms) // 1000 * 1000)
            if pilot_size(large) > 1000:
                raise RuntimeError("Cannot keep runtime benchmark within diagnostic trial budget")
        sizes = [0, max(1, large // 10), large]
        print("Pilot timings", pilot, "selected sizes", sizes, flush=True)
        raw = {arm: {str(n): [] for n in sizes} for arm in ARMS}
        preflight = [(n, x, y) for n in (0, 1, 37) for x, y in SEEDS]
        preflight.extend((n, *SEEDS[1]) for n in sizes[1:])
        for n, x, y in preflight:
            data = payload(n, x, y)
            expected = oracle(n, x, y)
            for arm in ARMS:
                check(arm, data, expected)
            checks.append({"input_hex": data.hex(), "expected_hex": expected.hex(), "status": 0})
        for data in (b"", payload(1, 2, 3)[:-1], payload(1, 2, 3)+b"x",
                     payload(10_000_001, 2, 3)):
            for arm in ARMS:
                check(arm, data, b"", 4)
            checks.append({"input_hex": data.hex(), "expected_hex": "", "status": 4})
        for trial in range(args.trials):
            order = [(arm, n) for arm in ARMS for n in sizes]
            rng.shuffle(order)
            x, y = SEEDS[trial % len(SEEDS)]
            for arm, n in order:
                data = payload(n, x, y)
                expected = oracle(n, x, y)
                ms = check(arm, data, expected)
                raw[arm][str(n)].append({"seed_x": x, "seed_y": y, "ms": ms})
        # Exercise actual paired-input replay with the same prebuilt executable.
        # This single-round smoke is a harness correctness check, never a speed result.
        smoke_manifest = work / "paired-smoke-manifest.json"
        smoke_manifest.write_text(json.dumps({
            "protocol": "windows-bootstrap-dynamic-loop-v1",
            "source_hashes": {"runtime-loop.runelle": sha256(HERE / "runtime-loop.runelle")},
            "selected_iteration_counts": sizes, "random_seed": SEED,
            "preflight_cases": checks,
            "results": {"runelle-bootstrap-native": {
                str(n): {"samples": raw["runelle-bootstrap-native"][str(n)]} for n in sizes}}
        }), encoding="utf-8")
        _, smoke = child([sys.executable, str(HERE / "bench-paired.py"),
                         "--manifest", str(smoke_manifest), "--baseline", str(exe),
                         "--candidate", str(exe), "--smoke", "--output",
                         str(work / "paired-smoke-results.json")], cwd=work)
        print(smoke.decode("utf-8"), end="")
        if args.services_output:
            _, services = child([sys.executable, str(HERE / "bench-services.py"),
                                 "--toolchain-directory", str(work), "--baseline", str(exe),
                                 "--output", str(args.services_output.resolve())], cwd=work)
            sys.stdout.flush()
            sys.stdout.buffer.write(services)
            sys.stdout.buffer.flush()
    summarized = {}
    for arm, by_size in raw.items():
        summarized[arm] = {}
        for n, samples in by_size.items():
            d = distribution([sample["ms"] for sample in samples])
            d["samples"] = samples
            if int(n):
                d["effective_million_iterations_per_second"] = int(n) / (1000 * d["median_ms"])
            summarized[arm][n] = d
    result = {
        "protocol": "windows-bootstrap-dynamic-loop-v1",
        "git": metadata(["git", "rev-parse", "HEAD"]),
        "host": {"os": platform.platform(), "arch": platform.machine(),
                 "cpu": metadata(["powershell.exe", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"]),
                 "logical_cpus": os.cpu_count(), "image": os.environ.get("ImageOS"),
                 "image_version": os.environ.get("ImageVersion")},
        "versions": {"node": metadata(["node", "--version"]),
                     "rust": metadata(["rustc", "--version", "--verbose"]),
                     "msvc": metadata(["cl.exe", "/Bv"]),
                     "link": link, "kernel32": sdk},
        "source_hashes": {p.name: sha256(p) for p in sorted(HERE.glob("runtime-loop.*"))},
        "bootstrap": bootstrap, "commands": {"execute": commands, "c_build": cc, "rust_build": rc},
        "correctness_checks": counts, "preflight_cases": checks, "random_seed": SEED,
        "pilot_observations": pilot, "selected_iteration_counts": sizes,
        "results": summarized,
        "limitations": [
            "Runelle's ordinary native scalar and scalar Wasm paths reject Bytes input; this is the separate native Windows bootstrap profile.",
            "External input selects count and seed; results vary with input. All arms validate identical seven-byte protocol and output four bytes.",
            "Fresh-process wall time includes process creation, stdin/stdout and computation; zero-loop separate startup, no baseline subtraction.",
            "Effective throughput includes normal launch and I/O, not isolated per-loop kernel latency.",
            "Runelle bootstrap profile uses cell services and loop budget; C/Rust implement checked arithmetic and the same externally bounded loop but are not implementations of Runelle's full runtime.",
            "No peak-memory measurement. Hosted VM results are not proof of physical hardware or universal speed.",
        ]
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    report = ["# Dynamic-input native Windows bootstrap benchmark", "",
              f"Correctness checks: {counts}/{counts}; native compiler stage2 == stage3 and emitted fixture bytes match.",
              "", f"| Arm | 0 iterations median ms | {sizes[1]:,} median ms | {sizes[2]:,} median ms | {sizes[2]:,} effective Miter/s |",
              "|---|---:|---:|---:|---:|"]
    for arm, by_size in summarized.items():
        report.append(f"| {arm} | {by_size['0']['median_ms']:.3f} | {by_size[str(sizes[1])]['median_ms']:.3f} | "
                      f"{by_size[str(sizes[2])]['median_ms']:.3f} | {by_size[str(sizes[2])]['effective_million_iterations_per_second']:.3f} |")
    report.extend(["", "Separate bootstrap profile, dynamic runtime inputs, no memory or universal speed claim. See JSON for p95 and raw observations."])
    summary = "\n".join(report) + "\n"
    print(summary)
    print("RUNTIME_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("RUNTIME_BENCHMARK_JSON_END")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write(summary)

if __name__ == "__main__":
    main()
