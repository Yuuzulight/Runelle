"""Pinned compiler arithmetic change on identical experimental local fixture."""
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
STACKED_INSTRUCTION = re.compile(MUT_INSTRUCTION.pattern[:-1] + r"|(?:05|2D|25|69C0).{8})")
LOCAL_RHS = r"(?:03|2B|23|0FAF)45(?:80|88|90|98|A0|A8|B0|B8|C0|C8|D0|D8|E0|E8|F0|F8)"
LOCAL_INSTRUCTION = re.compile(STACKED_INSTRUCTION.pattern[:-1] + r"|" + LOCAL_RHS + r")")
TRAP_STUB = "B90300000041FF5720"
TRAP_INSTRUCTION = re.compile(r"(?:" + TRAP_STUB + r"|0F80.{8}|" + LOCAL_INSTRUCTION.pattern[3:])
ARMS = ["baseline-69", "candidate-70", "c-msvc", "rust"]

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
    stats = decode_sites(blob, instruction=instruction, limit=limit)
    is_shared = instruction == TRAP_INSTRUCTION
    h = blob.hex().upper()
    if is_shared:
        if len(blob) < 26 or blob[12] != 0xE9 or h[34:52] != TRAP_STUB:
            raise AssertionError("Shared trap stub or entry jump missing")
        entry = 17 + int.from_bytes(blob[13:17], "little", signed=True)
        if entry < 26 or entry >= len(blob):
            raise AssertionError("Entry jump must skip shared trap")
    pos = 0
    branches = {"jo": 0, "jno": 0, "direct": 0}
    while pos < len(h):
        m = instruction.match(h, pos)
        if not m:
            raise AssertionError("Unrecognized instruction")
        code = m.group()
        start, end = pos // 2, m.end() // 2
        if code.startswith("0F80"):
            if not is_shared or end + int.from_bytes(blob[end-4:end], "little", signed=True) != 17:
                raise AssertionError("JO must target exactly the shared trap")
            branches["jo"] += 1
        elif code.startswith(("E8", "E9", "0F84", "71", "79")):
            width = 1 if code.startswith(("71", "79")) else 4
            target = end + int.from_bytes(blob[end-width:end], "little", signed=True)
            if is_shared and target == 17:
                raise AssertionError("Non-overflow direct branch into shared trap")
            branches["direct"] += 1
            if code.startswith("71"):
                branches["jno"] += 1
        elif code == TRAP_STUB:
            if not is_shared or start != 17:
                raise AssertionError("Unexpected grouped trap stub")
            stats["sites"]["abort"] = stats["sites"].get("abort", 0) + 1
        pos = m.end()
    if is_shared and (branches["jno"] or not branches["jo"]):
        raise AssertionError("Expected only shared overflow branches in candidate")
    stats["branch_counts"] = branches
    return {"source_sha256": hashlib.sha256(source_bytes).hexdigest(),
            "raw_sha256": hashlib.sha256(blob).hexdigest(), "raw_bytes": len(blob),
            "pe_sha256": sha256(exe), "pe_bytes": exe.stat().st_size,
            "stage2_stage3_raw_equal": True, "static_decode": stats}

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--baseline-root", required=True, type=Path)
    p.add_argument("--baseline-sha", required=True)
    p.add_argument("--candidate-root", required=True, type=Path)
    p.add_argument("--candidate-sha", required=True)
    p.add_argument("--manifest", type=Path, default=HERE / "paired-fixed-inputs.json")
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    candidate = args.candidate_root.resolve(strict=True)
    actual = subprocess.check_output(["git", "-C", str(candidate), "rev-parse", "HEAD"], text=True).strip()
    if actual != args.candidate_sha:
        raise RuntimeError(f"Unexpected candidate checkout {actual}")
    baseline = args.baseline_root.resolve(strict=True)
    base_ref = subprocess.check_output(["git", "-C", str(baseline), "rev-parse", "HEAD"], text=True).strip()
    if base_ref != args.baseline_sha or base_ref == actual:
        raise RuntimeError(f"Unexpected baseline checkout {base_ref}")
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
    src_local = local_source.read_bytes()
    link, sdk = discover_msvc()
    checks = 0
    records = []
    guard_tests = []
    raw = {arm: {str(n): [] for n in sizes} for arm in ARMS}
    pairs = {str(n): [] for n in sizes}
    rng = random.Random(manifest["random_seed"])
    with tempfile.TemporaryDirectory(prefix="runelle-mutlocals-") as tmp:
        work = Path(tmp)
        bootstrap, code, exes = {}, {}, {}
        roots = {"baseline-69": baseline, "candidate-70": candidate}
        instructions = {"baseline-69": LOCAL_INSTRUCTION, "candidate-70": TRAP_INSTRUCTION}
        for arm, root in roots.items():
            d = work / arm / "bootstrap"
            d.mkdir(parents=True)
            exe, details = build_toolchain(d, link, sdk, source_root=root, source=local_source)
            if not details["stage2_stage3_pe_equal"]:
                raise AssertionError("Bootstrap PE fixed point absent")
            blob = (d / "fixture.bin").read_bytes()
            code[arm] = descriptor(exe, blob, src_local, instruction=instructions[arm])
            hexcode = blob.hex().upper()
            local_rhs_offsets = []
            pos = 0
            while pos < len(hexcode):
                op = instructions[arm].match(hexcode, pos)
                if not op:
                    raise AssertionError("Static decoder failed")
                if re.fullmatch(LOCAL_RHS, op.group()):
                    local_rhs_offsets.append(pos // 2)
                pos = op.end()
            code[arm]["local_rhs_instruction_offsets"] = local_rhs_offsets
            bootstrap[arm] = details
            exes[arm] = exe
        if code["baseline-69"]["raw_sha256"] != "74375618adb784a0b34ce5f236e78585db721cbcd6ff3729e4ed31874c7d015d":
            raise AssertionError("Baseline fixture differs from previously verified bytes")
        if any(len(code[arm]["local_rhs_instruction_offsets"]) != 2 for arm in roots):
            raise AssertionError("Both compilers must keep the two local RHS operations")
        bstats = code["baseline-69"]["static_decode"]
        cstats = code["candidate-70"]["static_decode"]
        if bstats["branch_counts"]["jno"] != cstats["branch_counts"]["jo"]:
            raise AssertionError("Overflow check count changed")
        if bstats["sites"]["abort"] - cstats["sites"]["abort"] != cstats["branch_counts"]["jo"] - 1:
            raise AssertionError("Expected one shared abort instead of duplicated traps")
        for arm in roots:
            sites = code[arm]["static_decode"]["sites"]
            if sites.get("get", 0) or sites.get("put", 0):
                raise AssertionError("Unexpected cell services in local fixture")
        for key in ("read", "write"):
            if code["baseline-69"]["static_decode"]["sites"].get(key, 0) != code["candidate-70"]["static_decode"]["sites"].get(key, 0):
                raise AssertionError("Static service counts changed")
        cexe, rexe = work / "c.exe", work / "rust.exe"
        cc = ["cl.exe", "/nologo", "/O2", "/W4", "/WX", "/TC",
              str(HERE / "runtime-loop.c"), "/Fo" + str(work / "c.obj"), "/Fe" + str(cexe)]
        rc = ["rustc", "--edition=2021", "-Copt-level=3", "-Coverflow-checks=yes",
              str(HERE / "runtime-loop.rs"), "-o", str(rexe)]
        child(cc, cwd=work)
        child(rc, cwd=work)
        executables = {**exes, "c-msvc": cexe, "rust": rexe}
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
        for name, root in roots.items():
            src = src_local
            if src.count(b"limit 10000000") != 1:
                raise AssertionError("Expected exact original limit directive")
            guard_src = src.replace(b"limit 10000000", b"limit 1", 1)
            guard_exe, guard_blob = compile_fixture(work / name, guard_src, "guard", root, link, sdk)
            g = descriptor(guard_exe, guard_blob, guard_src, instruction=instructions[name], limit=1)
            for n, status in [(1, 0), (2, 6)]:
                data = payload(n, 123, 456)
                expected = oracle(n, 123, 456) if status == 0 else b""
                checked_exec(guard_exe, data, status, expected)
                checks += 1
                guard_tests.append({"representation": name, "input_hex": data.hex(), "status": status,
                                    "expected_hex": expected.hex(), "raw_sha256": g["raw_sha256"]})
        # Untimed overflow guard: preserving already emitted output and exact
        # status, while unchanged n=0 takes no overflow branch. Both are
        # compiled and checked across stage2/stage3 with exact decoder.
        point = b"  while n {\n"
        if src_local.count(point) != 1:
            raise AssertionError("Expected unique loop entry")
        overflow_src = src_local.replace(point, point + b"    write(42)\n    set x=add(2147483647,n)\n", 1)
        for name, root in roots.items():
            exe, blob = compile_fixture(work / name, overflow_src, "overflow", root, link, sdk)
            g = descriptor(exe, blob, overflow_src, instruction=instructions[name])
            for n, status, expected in [(0, 0, oracle(0, 123, 456)), (1, 3, b"*")]:
                data = payload(n, 123, 456)
                checked_exec(exe, data, status, expected)
                checks += 1
                guard_tests.append({"representation": name, "kind": "overflow-prefix", "input_hex": data.hex(),
                                    "status": status, "expected_hex": expected.hex(), "raw_sha256": g["raw_sha256"]})
        # Identical experimental local source for both pinned compiler arms. Pair executions adjacent
        # with alternating first arm; reference C/Rust are interleaved in the
        # same shuffled blocks, never compiled during a measurement.
        for trial in range(7):
            x, y = seeds[0][trial]
            order_sizes = sizes[:]
            rng.shuffle(order_sizes)
            for n in order_sizes:
                data = payload(n, x, y)
                status, out = expected_input(data)
                pair_order = ["baseline-69", "candidate-70"]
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
        delta = [row["ms"]["baseline-69"] - row["ms"]["candidate-70"] for row in pairs[key]]
        ratios = [row["ms"]["baseline-69"] / row["ms"]["candidate-70"] for row in pairs[key]]
        results[key] = {
            "arms": stats,
            "baseline_minus_candidate_ms": {"median": statistics.median(delta), "min": min(delta), "max": max(delta),
                                  "samples": delta, "candidate_faster_count": sum(x > 0 for x in delta)},
            "median_paired_speedup": statistics.median(ratios),
            "effective_million_iterations_per_second": {
                arm: n / (1000 * stats[arm]["median_ms"]) for arm in ARMS
            } if n else None,
        }
    result = {
        "protocol": "windows-bootstrap-shared-overflow-trap-v1", "baseline_sha": base_ref,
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
            "Identical experimental post-1.0 local-state fixture across both exact compiler commits; not unchanged v1.0.0 code.",
            "Both pinned compilers built once and fixture emitted from stage2 and stage3; fixed external count and seed inputs, identical checked recurrence, streams and exits.",
            "Fresh-process end-to-end wall times include launch and I/O; zero-loop startup is separate, no baseline subtraction.",
            "Reference C/Rust optimize equivalent local-state code with checked arithmetic and bounded external count; whole-language semantics differ.",
            "Seven rounds provide a diagnostic, nearest-rank p95 is maximum; no universal speed or peak-memory claim."
        ]
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    report = ["# Windows shared-overflow-trap diagnostic", "",
              f"Baseline {base_ref}, candidate {actual}; correctness checks {checks}/{checks}.",
              f"Same local fixture raw bytes {code['baseline-69']['raw_bytes']} -> {code['candidate-70']['raw_bytes']}; no cell sites in either.",
              "", "| Iterations | Baseline #69 median ms | Candidate #70 median ms | C median ms | Rust median ms | Baseline/candidate paired median speedup | Faster pairs |",
              "|---:|---:|---:|---:|---:|---:|---:|"]
    for n, row in results.items():
        med = [row["arms"][arm]["median_ms"] for arm in ARMS]
        report.append(f"| {int(n):,} | {med[0]:.3f} | {med[1]:.3f} | {med[2]:.3f} | {med[3]:.3f} | "
                      f"{row['median_paired_speedup']:.3f}x | {row['baseline_minus_candidate_ms']['candidate_faster_count']}/7 |")
    report.extend(["", "Identical experimental source representation; measurements include process launch and I/O. No v1.0.0 unchanged code speed claim."])
    summary = "\n".join(report) + "\n"
    print(summary)
    print("SHARED_TRAP_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("SHARED_TRAP_BENCHMARK_JSON_END")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write(summary)

if __name__ == "__main__":
    main()
