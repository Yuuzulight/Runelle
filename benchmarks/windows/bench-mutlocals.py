"""Experimental native mutable-local representation vs cell loop on one host."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import re
import runpy
import statistics
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
protocol = runpy.run_path(str(HERE / "bench-runtime.py"))
build_toolchain = protocol["build_toolchain"]
discover_msvc, child = protocol["discover_msvc"], protocol["child"]
sha256, distribution, metadata = protocol["sha256"], protocol["distribution"], protocol["metadata"]
oracle, payload = protocol["oracle"], protocol["payload"]
decoder = runpy.run_path(str(HERE / "bench-services.py"))
decode_sites = decoder["decode_sites"]
# Exact mutable-local store opcode added by candidate compiler. Retain the
# existing limited compiler instruction subset and guarded service decoding.
MUT_INSTRUCTION = re.compile(decoder["INSTRUCTION"].pattern[:-1] + r"|8945(?:80|88|90|98|A0|A8|B0|B8|C0|C8|D0|D8|E0|E8|F0|F8))")
ARMS = ["runelle-cells", "runelle-experimental-mut", "c-msvc", "rust"]

def expected_input(data):
    if len(data) != 7:
        return 4, b""
    n = int.from_bytes(data[:3], "little")
    if n > 10_000_000:
        return 4, b""
    x = int.from_bytes(data[3:5], "little")
    y = int.from_bytes(data[5:7], "little")
    return 0, oracle(n, x, y)

def checked_exec(exe, data, expected_status, expected_output):
    start = time.perf_counter_ns()
    r = subprocess.run([str(exe)], input=data, capture_output=True,
                       cwd=exe.parent, timeout=3)
    ms = (time.perf_counter_ns() - start) / 1_000_000
    if r.returncode != expected_status or r.stdout != expected_output:
        raise AssertionError(f"{exe.name}: input {data.hex()} expected "
                             f"{expected_status}/{expected_output.hex()} got {r.returncode}/{r.stdout.hex()}")
    return ms

def compile_fixture(work, source_bytes, name, source_root, link, sdk):
    stage2 = work / "bootstrap" / "stage2.exe"
    stage3 = work / "bootstrap" / "stage3.exe"
    _, raw2 = child([str(stage2)], data=source_bytes)
    _, raw3 = child([str(stage3)], data=source_bytes)
    if not raw2 or raw2 != raw3:
        raise RuntimeError(f"{name}: empty output or stage2/stage3 emitted bytes differ")
    blob = work / (name + ".bin")
    exe = work / (name + ".exe")
    blob.write_bytes(raw3)
    child(["pwsh", "-NoProfile", "-File", str(source_root / "bootstrap" / "runtime" / "package.ps1"),
           "-Blob", str(blob), "-Out", str(exe), "-ToolDir", str(Path(link).parent), "-Kernel32", sdk])
    return exe, raw3

def descriptor(exe, blob, source_bytes, instruction=MUT_INSTRUCTION, limit=10_000_000):
    return {"source_sha256": hashlib.sha256(source_bytes).hexdigest(),
            "raw_sha256": hashlib.sha256(blob).hexdigest(), "raw_bytes": len(blob),
            "pe_sha256": sha256(exe), "pe_bytes": exe.stat().st_size,
            "stage2_stage3_raw_equal": True, "static_decode": decode_sites(blob, instruction=instruction, limit=limit)}

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--candidate-root", required=True, type=Path)
    p.add_argument("--candidate-sha", required=True)
    p.add_argument("--manifest", type=Path, default=HERE / "paired-fixed-inputs.json")
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    candidate = args.candidate_root.resolve(strict=True)
    actual = subprocess.check_output(["git", "-C", str(candidate), "rev-parse", "HEAD"], text=True).strip()
    if actual != args.candidate_sha:
        raise RuntimeError(f"Unexpected candidate checkout {actual}")
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    cell_source = HERE / "runtime-loop.runelle"
    local_source = HERE / "runtime-loop-mut.runelle"
    if manifest["protocol"] != "windows-bootstrap-dynamic-loop-v1" or manifest["source_hashes"]["runtime-loop.runelle"] != sha256(cell_source):
        raise ValueError("Unexpected fixed manifest or original cell source")
    sizes = manifest["selected_iteration_counts"]
    if sizes != [0, 356800, 3568000]:
        raise ValueError("Expected fixed previous iteration counts")
    samples = manifest["results"]["runelle-bootstrap-native"]
    seeds = {n: [(r["seed_x"], r["seed_y"]) for r in samples[str(n)]["samples"]] for n in sizes}
    if len(seeds[0]) != 7 or any(seeds[n] != seeds[0] for n in sizes):
        raise ValueError("Expected fixed original seven seed rounds")
    if any(not 0 <= v <= 65535 for x, y in seeds[0] for v in (x, y)):
        raise ValueError("Seed out of range")
    src_cell, src_local = cell_source.read_bytes(), local_source.read_bytes()
    link, sdk = discover_msvc()
    checks = 0
    records = []
    guard_tests = []
    raw = {arm: {str(n): [] for n in sizes} for arm in ARMS}
    pairs = {str(n): [] for n in sizes}
    rng = random.Random(manifest["random_seed"])
    with tempfile.TemporaryDirectory(prefix="runelle-mutlocals-") as tmp:
        work = Path(tmp)
        bootstrap_dir = work / "bootstrap"
        bootstrap_dir.mkdir()
        cell_exe, bootstrap = build_toolchain(bootstrap_dir, link, sdk, source_root=candidate, source=cell_source)
        cell_blob = (bootstrap_dir / "fixture.bin").read_bytes()
        local_exe, local_blob = compile_fixture(work, src_local, "mut", candidate, link, sdk)
        code = {"runelle-cells": descriptor(cell_exe, cell_blob, src_cell),
                "runelle-experimental-mut": descriptor(local_exe, local_blob, src_local)}
        cell_sites = code["runelle-cells"]["static_decode"]["sites"]
        local_sites = code["runelle-experimental-mut"]["static_decode"]["sites"]
        if (cell_sites.get("get"), cell_sites.get("put")) != (10, 6):
            raise AssertionError(f"Unexpected old-cell service sites: {cell_sites}")
        if local_sites.get("get", 0) or local_sites.get("put", 0):
            raise AssertionError(f"Experimental mutable fixture still calls cell services: {local_sites}")
        if any(cell_sites.get(k, 0) != local_sites.get(k, 0) for k in ("read", "write")):
            raise AssertionError("Read/write service count changed")
        cexe, rexe = work / "c.exe", work / "rust.exe"
        cc = ["cl.exe", "/nologo", "/O2", "/W4", "/WX", "/TC",
              str(HERE / "runtime-loop.c"), "/Fo" + str(work / "c.obj"), "/Fe" + str(cexe)]
        rc = ["rustc", "--edition=2021", "-Copt-level=3", "-Coverflow-checks=yes",
              str(HERE / "runtime-loop.rs"), "-o", str(rexe)]
        child(cc, cwd=work)
        child(rc, cwd=work)
        executables = dict(zip(ARMS, (cell_exe, local_exe, cexe, rexe)))
        code["c-msvc"] = {"source_sha256": sha256(HERE / "runtime-loop.c"), "pe_sha256": sha256(cexe), "pe_bytes": cexe.stat().st_size}
        code["rust"] = {"source_sha256": sha256(HERE / "runtime-loop.rs"), "pe_sha256": sha256(rexe), "pe_bytes": rexe.stat().st_size}
        for case in manifest["preflight_cases"]:
            data = bytes.fromhex(case["input_hex"])
            status, out = expected_input(data)
            if status != case["status"] or out != bytes.fromhex(case["expected_hex"]):
                raise ValueError("Manifest expected output differs from oracle")
            for exe in executables.values():
                checked_exec(exe, data, status, out)
                checks += 1
        # Explicit maximum successful bound plus unchanged invalid over-bound
        # in the fixed manifest. These are untimed preflight cases.
        bound_input = payload(10_000_000, 65535, 1)
        status, out = expected_input(bound_input)
        for exe in executables.values():
            checked_exec(exe, bound_input, status, out)
            checks += 1
        # Exercise the loop-budget guard itself on matching fixtures with a
        # reduced directive: n=1 must succeed; n=2 must abort(6) with no output.
        for name, src in [("cells", src_cell), ("mut", src_local)]:
            if src.count(b"limit 10000000") != 1:
                raise AssertionError("Expected exact original limit directive")
            guard_src = src.replace(b"limit 10000000", b"limit 1", 1)
            guard_exe, guard_blob = compile_fixture(work, guard_src, "guard-" + name, candidate, link, sdk)
            g = descriptor(guard_exe, guard_blob, guard_src, limit=1)
            for n, status in [(1, 0), (2, 6)]:
                data = payload(n, 123, 456)
                expected = oracle(n, 123, 456) if status == 0 else b""
                checked_exec(guard_exe, data, status, expected)
                checks += 1
                guard_tests.append({"representation": name, "input_hex": data.hex(), "status": status,
                                    "expected_hex": expected.hex(), "raw_sha256": g["raw_sha256"]})
        # Same candidate compiler for both Runelle arms. Pair executions adjacent
        # with alternating first arm; reference C/Rust are interleaved in the
        # same shuffled blocks, never compiled during a measurement.
        for trial in range(7):
            x, y = seeds[0][trial]
            order_sizes = sizes[:]
            rng.shuffle(order_sizes)
            for n in order_sizes:
                data = payload(n, x, y)
                status, out = expected_input(data)
                pair_order = ["runelle-cells", "runelle-experimental-mut"]
                if (trial + sizes.index(n)) % 2:
                    pair_order.reverse()
                references = ["c-msvc", "rust"]
                rng.shuffle(references)
                groups = [pair_order, references]
                rng.shuffle(groups)
                row = {"round": trial, "iterations": n, "seed_x": x, "seed_y": y,
                       "input_hex": data.hex(), "expected_hex": out.hex(), "order": groups,
                       "ms": {}}
                for group in groups:
                    for arm in group:
                        ms = checked_exec(executables[arm], data, status, out)
                        raw[arm][str(n)].append(ms)
                        row["ms"][arm] = ms
                        checks += 1
                pairs[str(n)].append(row)
                records.append(row)
    results = {}
    for n in sizes:
        key = str(n)
        stats = {arm: distribution(raw[arm][key]) for arm in ARMS}
        delta = [row["ms"]["runelle-cells"] - row["ms"]["runelle-experimental-mut"] for row in pairs[key]]
        ratios = [row["ms"]["runelle-cells"] / row["ms"]["runelle-experimental-mut"] for row in pairs[key]]
        results[key] = {
            "arms": stats,
            "cell_minus_mut_ms": {"median": statistics.median(delta), "min": min(delta), "max": max(delta),
                                  "samples": delta, "mut_faster_count": sum(x > 0 for x in delta)},
            "median_paired_cell_over_mut_speedup": statistics.median(ratios),
            "effective_million_iterations_per_second": {
                arm: n / (1000 * stats[arm]["median_ms"]) for arm in ARMS
            } if n else None,
        }
    result = {
        "protocol": "windows-bootstrap-experimental-mut-locals-v1",
        "candidate_sha": actual, "harness_git": metadata(["git", "rev-parse", "HEAD"]),
        "host": {"cpu": metadata(["powershell.exe", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"]),
                 "image": os.environ.get("ImageOS"), "image_version": os.environ.get("ImageVersion"),
                 "logical_cpus": os.cpu_count()},
        "toolchains": {"node": metadata(["node", "--version"]), "rust": metadata(["rustc", "--version", "--verbose"]),
                       "msvc": metadata(["cl.exe", "/Bv"]), "link": link, "kernel32": sdk},
        "manifest_sha256": sha256(args.manifest), "sizes": sizes, "rounds": 7,
        "correctness_checks": checks, "guard_tests": guard_tests,
        "bootstrap": bootstrap, "code": code, "build_commands": {"c": cc, "rust": rc},
        "schedule": records, "results": results,
        "limitations": [
            "Explicit experimental post-1.0 bootstrap feature and new source representation; not unchanged v1.0.0 code.",
            "Same exact candidate compiler builds both Runelle fixtures once; fixed external count and seed inputs, identical checked recurrence, streams and exits.",
            "Fresh-process end-to-end wall times include launch and I/O; zero-loop startup is separate, no baseline subtraction.",
            "Reference C/Rust optimize equivalent local-state code with checked arithmetic and bounded external count; whole-language semantics differ.",
            "Seven rounds provide a diagnostic, nearest-rank p95 is maximum; no universal speed or peak-memory claim."
        ]
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    report = ["# Experimental Windows native mutable-local benchmark", "",
              f"Same exact candidate: {actual}; correctness checks {checks}/{checks}.",
              f"Cell fixture raw bytes {code['runelle-cells']['raw_bytes']}, local fixture {code['runelle-experimental-mut']['raw_bytes']}; "
              f"static get/put sites {cell_sites['get']}/{cell_sites['put']} -> 0/0.",
              "", "| Iterations | Cells median ms | Experimental locals median ms | C median ms | Rust median ms | Cell/locals paired median speedup | Faster pairs |",
              "|---:|---:|---:|---:|---:|---:|---:|"]
    for n, row in results.items():
        med = [row["arms"][arm]["median_ms"] for arm in ARMS]
        report.append(f"| {int(n):,} | {med[0]:.3f} | {med[1]:.3f} | {med[2]:.3f} | {med[3]:.3f} | "
                      f"{row['median_paired_cell_over_mut_speedup']:.3f}x | {row['cell_minus_mut_ms']['mut_faster_count']}/7 |")
    report.extend(["", "New source representation and experimental feature; measurements include process launch and I/O. No v1.0.0 unchanged code speed claim."])
    summary = "\n".join(report) + "\n"
    print(summary)
    print("MUTLOCALS_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("MUTLOCALS_BENCHMARK_JSON_END")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write(summary)

if __name__ == "__main__":
    main()
