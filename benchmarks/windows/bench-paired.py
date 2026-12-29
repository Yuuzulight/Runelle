"""Replay a prior dynamic benchmark's exact inputs on two prebuilt native PEs."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import runpy
import statistics
import subprocess
import time

HERE = Path(__file__).resolve().parent
protocol = runpy.run_path(str(HERE / "bench-runtime.py"))
oracle = protocol["oracle"]
payload = protocol["payload"]
distribution = protocol["distribution"]
sha256 = protocol["sha256"]
metadata = protocol["metadata"]

def expected(data):
    if len(data) != 7:
        return 4, b""
    n = int.from_bytes(data[:3], "little")
    if n > 10_000_000:
        return 4, b""
    x = int.from_bytes(data[3:5], "little")
    y = int.from_bytes(data[5:7], "little")
    return 0, oracle(n, x, y)

def run(exe, data, status, out):
    start = time.perf_counter_ns()
    p = subprocess.run([str(exe)], input=data, capture_output=True, cwd=exe.parent, timeout=3)
    elapsed = (time.perf_counter_ns() - start) / 1_000_000
    if p.returncode != status or p.stdout != out:
        raise AssertionError(f"{exe.name} input={data.hex()} expected={status}/{out.hex()} got={p.returncode}/{p.stdout.hex()}")
    return elapsed

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", required=True, type=Path, help="Prior runtime-benchmark-results.json")
    p.add_argument("--baseline", required=True, type=Path, help="Prebuilt baseline runtime-loop PE")
    p.add_argument("--candidate", required=True, type=Path, help="Prebuilt candidate runtime-loop PE")
    p.add_argument("--output", required=True, type=Path)
    p.add_argument("--smoke", action="store_true", help="Same-binary single-round harness check, not performance evidence")
    args = p.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    if manifest.get("protocol") != "windows-bootstrap-dynamic-loop-v1":
        raise ValueError("Wrong benchmark protocol")
    if manifest["source_hashes"]["runtime-loop.runelle"] != sha256(HERE / "runtime-loop.runelle"):
        raise ValueError("Fixture source differs from the original benchmark")
    sizes = manifest["selected_iteration_counts"]
    if len(sizes) != 3 or sorted(sizes) != sizes or not 0 == sizes[0] < sizes[1] < sizes[2] <= 10_000_000:
        raise ValueError("Invalid fixed iteration counts")
    entries = manifest["results"]["runelle-bootstrap-native"]
    seeds = {n: [(sample["seed_x"], sample["seed_y"]) for sample in entries[str(n)]["samples"]] for n in sizes}
    rounds = len(seeds[0])
    if not 5 <= rounds <= 30 or any(seeds[n] != seeds[0] for n in sizes):
        raise ValueError("Inconsistent original trial seed sequence")
    if any(not 0 <= seed <= 65535 for pair in seeds[0] for seed in pair):
        raise ValueError("Invalid seed")
    exes = {"baseline": args.baseline.resolve(strict=True), "candidate": args.candidate.resolve(strict=True)}
    if exes["baseline"] == exes["candidate"] and not args.smoke:
        raise ValueError("Same path: use --smoke only for harness verification")
    hashes = {key: sha256(exe) for key, exe in exes.items()}
    checks = 0
    for case in manifest["preflight_cases"]:
        data = bytes.fromhex(case["input_hex"])
        status, out = expected(data)
        if status != case["status"] or out != bytes.fromhex(case["expected_hex"]):
            raise ValueError("Manifest's expected result does not match oracle")
        for exe in exes.values():
            run(exe, data, status, out)
            checks += 1
    rng = random.Random(manifest["random_seed"])
    observations = {str(n): [] for n in sizes}
    schedule = []
    for round_idx in range(1 if args.smoke else rounds):
        order = sizes[:]
        rng.shuffle(order)
        for n in order:
            x, y = seeds[n][round_idx]
            data = payload(n, x, y)
            status, out = expected(data)
            # Alternate which prebuilt executable runs first for each pair.
            arms = ["baseline", "candidate"] if len(schedule) % 2 == 0 else ["candidate", "baseline"]
            row = {"round": round_idx, "iterations": n, "seed_x": x, "seed_y": y,
                   "input_hex": data.hex(), "expected_hex": out.hex(), "order": arms}
            for arm in arms:
                row[arm + "_ms"] = run(exes[arm], data, status, out)
                checks += 1
            observations[str(n)].append(row)
            schedule.append(row)
    summarized = {}
    for n, rows in observations.items():
        base = distribution([r["baseline_ms"] for r in rows])
        candidate = distribution([r["candidate_ms"] for r in rows])
        summarized[n] = {"baseline": base, "candidate": candidate,
                         "median_paired_speedup": statistics.median(r["baseline_ms"] / r["candidate_ms"] for r in rows)}
    result = {"protocol": "windows-bootstrap-dynamic-paired-v1",
              "smoke_only": args.smoke, "manifest_sha256": sha256(args.manifest),
              "fixture_sha256": manifest["source_hashes"]["runtime-loop.runelle"],
              "git": metadata(["git", "rev-parse", "HEAD"]),
              "binary_sha256": hashes, "binary_bytes_identical": hashes["baseline"] == hashes["candidate"],
              "correctness_checks": checks, "sizes": sizes,
              "schedule": schedule, "results": summarized,
              "limits": "Same-VM fresh processes including launch and I/O; no adaptive reduction, kernel-only or memory claim."}
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    if args.smoke:
        print(f"Paired harness same-binary smoke: {checks}/{checks} correct; timings not performance evidence")
    else:
        print(json.dumps({k: v for k, v in result.items() if k != "schedule"}, indent=2))
        print("Raw paired observations:", args.output)

if __name__ == "__main__":
    main()
