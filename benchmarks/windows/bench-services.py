"""Incremental end-to-end cell-service diagnostic; not kernel profiling."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import re
import runpy
import statistics
import subprocess
import time

HERE = Path(__file__).resolve().parent
protocol = runpy.run_path(str(HERE / "bench-runtime.py"))
ROOT = protocol["ROOT"]
oracle, payload = protocol["oracle"], protocol["payload"]
child, discover_msvc = protocol["child"], protocol["discover_msvc"]
sha256, distribution, metadata = protocol["sha256"], protocol["distribution"], protocol["metadata"]

# Decode the original limited bootstrap emitter's instruction subset, adapted
# from bootstrap/check-r14.ps1. Guarded service sequences count as one site.
INSTRUCTION = re.compile(
    r"(?:4156415541FF57(?:00|08|10|18|20)415D415E|41FF5720|"
    r"41BD.{8}|41FFCD|41BE.{8}|41FF(?:CE|C6)|(?:E8|E9|0F84|B8|B9).{8}|"
    r"(?:71|79).{2}|4889E5|488B45.{2}|89442404|89C0|48C1E820|"
    r"8B45.{2}|C2.{4}|0FAFC2|0F94C0|0F9CC0|0FB6C0|89(?:C1|C2|D1)|"
    r"(?:01|29|21|39)D0|D3E8|85C0|50|55|58|59|5D|C3)"
)
SERVICE_NAMES = {"00": "read", "08": "write", "10": "get", "18": "put", "20": "abort"}
INSERTIONS = {"extra-get": b"    get(1)\n", "identity-get-put": b"    put(1,get(1))\n"}
EXTRA = {"extra-get": {"get": 1}, "identity-get-put": {"get": 1, "put": 1}}
COMPILER_HASH = "17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a"

def decode_sites(blob, instruction=INSTRUCTION, limit=10_000_000):
    h = blob.hex().upper()
    if not blob.startswith(b"\x41\xbd" + limit.to_bytes(4, "little")):
        raise AssertionError("Expected limited native profile prefix")
    pc = 0
    starts, targets = set(), []
    ticks = 0
    counts = Counter()
    sites = []
    while pc < len(blob):
        m = instruction.match(h, 2 * pc)
        if not m:
            raise AssertionError(f"Unrecognized/truncated/unguarded instruction at byte {pc}")
        op = m.group()
        starts.add(pc)
        end = m.end() // 2
        if op.startswith("4156415541FF57"):
            name = SERVICE_NAMES[op[14:16]]
            counts[name] += 1
            sites.append({"service": name, "offset": pc})
        elif op == "41FF5720":
            counts["abort"] += 1
        elif op == "41FFCD":
            ticks += 1
        elif op.startswith(("E8", "E9", "0F84")):
            targets.append(end + int.from_bytes(blob[end-4:end], "little", signed=True))
        elif op.startswith(("71", "79")):
            targets.append(end + int.from_bytes(blob[end-1:end], "little", signed=True))
        pc = end
    if any(t not in starts for t in targets):
        raise AssertionError("Invalid static transfer boundary")
    if ticks != 1:
        raise AssertionError("Expected one bounded while-loop tick site")
    return {"sites": dict(counts), "tick_sites": ticks, "decoded_instructions": len(starts),
            "guarded_service_offsets": sites}

def expected_input(data):
    if len(data) != 7:
        return 4, b""
    n = int.from_bytes(data[:3], "little")
    if n > 10_000_000:
        return 4, b""
    x = int.from_bytes(data[3:5], "little")
    y = int.from_bytes(data[5:7], "little")
    return 0, oracle(n, x, y)

def checked_exec(exe, data, status, expected):
    start = time.perf_counter_ns()
    p = subprocess.run([str(exe)], input=data, capture_output=True, cwd=exe.parent, timeout=3)
    ms = (time.perf_counter_ns() - start) / 1_000_000
    if p.returncode != status or p.stdout != expected:
        raise AssertionError(f"{exe.name}: input {data.hex()} expected {status}/{expected.hex()} got {p.returncode}/{p.stdout.hex()}")
    return ms

def summarize_pairs(rows, n, extra):
    base = distribution([r["baseline_ms"] for r in rows])
    variant = distribution([r["variant_ms"] for r in rows])
    diffs = [r["variant_ms"] - r["baseline_ms"] for r in rows]
    delta = statistics.median(diffs)
    result = {"baseline": base, "variant": variant,
              "paired_delta_ms": {"median": delta, "min": min(diffs), "max": max(diffs),
                                  "samples": diffs, "positive": sum(x > 0 for x in diffs),
                                  "negative": sum(x < 0 for x in diffs)},
              "median_paired_baseline_over_variant": statistics.median(r["baseline_ms"] / r["variant_ms"] for r in rows)}
    if n:
        result["median_incremental_ns_per_iteration"] = delta * 1_000_000 / n
        result["median_incremental_ns_per_added_service_average"] = delta * 1_000_000 / (n * extra)
    return result

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--toolchain-directory", required=True, type=Path)
    p.add_argument("--baseline", required=True, type=Path)
    p.add_argument("--manifest", type=Path, default=HERE / "paired-fixed-inputs.json")
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    # This diagnostic is specifically original-main bootstrap, not the later
    # immediate-arithmetic candidate. Validate the pinned source fingerprint.
    if sha256(ROOT / "bootstrap" / "compiler.runelle") != COMPILER_HASH:
        raise ValueError("Unexpected baseline compiler version")
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    source_path = HERE / "runtime-loop.runelle"
    src = source_path.read_bytes()
    if manifest["protocol"] != "windows-bootstrap-dynamic-loop-v1" or manifest["source_hashes"]["runtime-loop.runelle"] != sha256(source_path):
        raise ValueError("Unexpected benchmark manifest/source")
    sizes = manifest["selected_iteration_counts"]
    if sizes != [0, 356800, 3568000]:
        raise ValueError("Expected fixed original counts")
    samples = manifest["results"]["runelle-bootstrap-native"]
    seeds = {n: [(v["seed_x"], v["seed_y"]) for v in samples[str(n)]["samples"]] for n in sizes}
    if len(seeds[0]) != 7 or any(seeds[n] != seeds[0] for n in sizes):
        raise ValueError("Expected seven original manifest seed rounds")
    if any(not 0 <= v <= 65535 for pair in seeds[0] for v in pair):
        raise ValueError("Invalid seed input")
    root = args.toolchain_directory.resolve(strict=True)
    base_exe = args.baseline.resolve(strict=True)
    stage2 = root / "stage2.exe"
    stage3 = root / "stage3.exe"
    if sha256(root / "stage2.bin") != sha256(root / "stage3.bin"):
        raise RuntimeError("Bootstrap stage fixed point absent")
    blob = (root / "fixture.bin").read_bytes()
    # Original verified fixture output hash, independent of PE timestamps.
    if hashlib.sha256(blob).hexdigest() != "acf0eb06541415c7734e11bf933912ab5ce70579d05b3e54c708953981b01789":
        raise ValueError("Unexpected baseline fixture binary")
    base_sites = decode_sites(blob)
    executables = {"baseline": base_exe}
    code = {"baseline": {"source_sha256": sha256(source_path), "raw_sha256": hashlib.sha256(blob).hexdigest(),
                         "raw_bytes": len(blob), "pe_sha256": sha256(base_exe), "pe_bytes": base_exe.stat().st_size,
                         "static_decode": base_sites}}
    link, sdk = discover_msvc()
    package = ROOT / "bootstrap" / "runtime" / "package.ps1"
    insertion = b"  while get(0) {\n"
    if src.count(insertion) != 1:
        raise ValueError("Expected one exact loop insertion point")
    for arm, added in INSERTIONS.items():
        variant = src.replace(insertion, insertion + added, 1)
        # The only source difference is the added in-range identity service.
        if variant.replace(insertion + added, insertion, 1) != src:
            raise AssertionError("Unexpected fixture mutation")
        _, raw2 = child([str(stage2)], data=variant)
        _, raw3 = child([str(stage3)], data=variant)
        if not raw2 or raw2 != raw3:
            raise RuntimeError("Variant stage2/stage3 emitted bytes differ")
        sites = decode_sites(raw3)
        delta = {key: sites["sites"].get(key, 0) - base_sites["sites"].get(key, 0)
                 for key in SERVICE_NAMES.values()}
        if any(value != EXTRA[arm].get(key, 0) for key, value in delta.items()):
            raise AssertionError(f"Static service delta mismatch: {arm} {delta}")
        bpath = root / (arm + ".bin")
        epath = root / (arm + ".exe")
        bpath.write_bytes(raw3)
        child(["pwsh", "-NoProfile", "-File", str(package), "-Blob", str(bpath), "-Out", str(epath),
               "-ToolDir", str(Path(link).parent), "-Kernel32", sdk])
        executables[arm] = epath
        code[arm] = {"source_sha256": hashlib.sha256(variant).hexdigest(), "added_statement": added.decode().strip(),
                     "raw_sha256": sha256(bpath), "raw_bytes": len(raw3), "pe_sha256": sha256(epath),
                     "pe_bytes": epath.stat().st_size, "stage2_stage3_raw_equal": True,
                     "static_decode": sites, "extra_static_service_sites": delta}
    checks = 0
    for case in manifest["preflight_cases"]:
        data = bytes.fromhex(case["input_hex"])
        status, out = expected_input(data)
        if status != case["status"] or out != bytes.fromhex(case["expected_hex"]):
            raise ValueError("Manifest expected output differs from independent oracle")
        for exe in executables.values():
            checked_exec(exe, data, status, out)
            checks += 1
    rng = random.Random(manifest["random_seed"])
    raw = {arm: {str(n): [] for n in sizes} for arm in INSERTIONS}
    schedule = []
    for trial in range(7):
        x, y = seeds[0][trial]
        pairs = [(arm, n) for arm in INSERTIONS for n in sizes]
        rng.shuffle(pairs)
        for arm, n in pairs:
            data = payload(n, x, y)
            status, out = expected_input(data)
            order = ["baseline", arm] if len(schedule) % 2 == 0 else [arm, "baseline"]
            row = {"round": trial, "variant": arm, "iterations": n,
                   "seed_x": x, "seed_y": y, "input_hex": data.hex(), "expected_hex": out.hex(), "order": order}
            for key in order:
                ms = checked_exec(executables[key], data, status, out)
                row["baseline_ms" if key == "baseline" else "variant_ms"] = ms
                checks += 1
            raw[arm][str(n)].append(row)
            schedule.append(row)
    result = {"protocol": "windows-bootstrap-cell-service-v1",
              "git": metadata(["git", "rev-parse", "HEAD"]),
              "host": metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
              "manifest_sha256": sha256(args.manifest), "compiler_source_sha256": COMPILER_HASH,
              "bootstrap_stage2_stage3_raw_equal": True, "code": code,
              "correctness_checks": checks, "sizes": sizes, "rounds": 7,
              "baseline_dynamic_services_per_true_iteration": {"get": 6, "put": 3},
              "services": EXTRA, "schedule": schedule,
              "results": {arm: {str(n): summarize_pairs(raw[arm][str(n)], n, sum(EXTRA[arm].values()))
                                for n in sizes} for arm in INSERTIONS},
              "limitations": ["Same-host fresh-process paired wall-clock, not isolated kernel profiling.",
                  "Added read and identity read/write execute each true iteration; all output/state is unchanged.",
                  "Incremental delta includes argument setup, guard wrapper, service call and generated instruction/cache effects.",
                  "Two-call average is not an isolated write cost; no baseline-subtracted throughput or memory claim.",
                  "Zero-loop controls expose launch noise; p95 with seven trials is the observed maximum."]}
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    report = ["# Native bootstrap incremental cell-service diagnostic", "",
              f"Correctness: {checks}/{checks}; baseline and variants prebuilt once; emitted static service deltas verified.",
              "", f"Raw code sizes: baseline {code['baseline']['raw_bytes']} B, extra get {code['extra-get']['raw_bytes']} B, identity pair {code['identity-get-put']['raw_bytes']} B.",
              "", "| Variant | Iterations | Base median ms | Variant median ms | Paired delta median [min,max] ms | Positive deltas | Incremental ns per added call (average) |",
              "|---|---:|---:|---:|---:|---:|---:|"]
    for arm, by_size in result["results"].items():
        for n, row in by_size.items():
            d = row["paired_delta_ms"]
            ns = f"{row['median_incremental_ns_per_added_service_average']:.3f}" if int(n) else "n/a"
            report.append(f"| {arm} | {int(n):,} | {row['baseline']['median_ms']:.3f} | {row['variant']['median_ms']:.3f} | {d['median']:.3f} [{d['min']:.3f},{d['max']:.3f}] | {d['positive']}/7 | {ns} |")
    report.append("\nIncremental end-to-end cost; no isolated call/kernel timing or separate write-cost claim.")
    summary = "\n".join(report) + "\n"
    print(summary)
    print("SERVICE_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("SERVICE_BENCHMARK_JSON_END")
    import os
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write(summary)

if __name__ == "__main__":
    main()
