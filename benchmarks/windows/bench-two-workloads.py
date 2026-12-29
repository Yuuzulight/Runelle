"""Two separate dynamic checked workloads, pinned #70, one Windows hosted runner."""
import argparse
import ctypes
from ctypes import wintypes
import functools
import json
import os
from pathlib import Path
import random
import runpy
import statistics
import struct
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
pinned = runpy.run_path(str(HERE / "bench-shared-trap.py"))
build_toolchain = pinned["build_toolchain"]
discover_msvc, child = pinned["discover_msvc"], pinned["child"]
sha256, distribution, metadata = pinned["sha256"], pinned["distribution"], pinned["metadata"]
payload, recurrence_oracle = pinned["payload"], pinned["oracle"]
compile_fixture, descriptor = pinned["compile_fixture"], pinned["descriptor"]
checked_exec, TRAP_INSTRUCTION = pinned["checked_exec"], pinned["TRAP_INSTRUCTION"]
ARMS = ("runelle", "c-msvc", "rust")
SIZES = (0, 356800, 3568000)
CANDIDATE = "3cc3172689d9afa00b0a456f91c5f7b3dd987343"

@functools.lru_cache(maxsize=8)
def branch_cycle(seed):
    # Independent arbitrary-precision integer recurrence, using modulo instead
    # of machine masks; compute the complete LCG cycle and signed prefix sums.
    x = seed
    seq = [x]
    prefix = [0]
    for i in range(65536):
        x = (25173*x + 13849) % 65536
        if x == seed and i != 65535:
            raise AssertionError("LCG cycle shorter than expected")
        seq.append(x)
        delta = x if x < 32768 else -x
        prefix.append(prefix[-1] + delta)
    if x != seed or len(set(seq[:-1])) != 65536:
        raise AssertionError("LCG cycle must visit all 65536 states")
    return seq, prefix

def branch_oracle(n, x, y):
    seq, prefix = branch_cycle(x)
    cycles, remainder = divmod(n, 65536)
    return struct.pack("<HH", seq[remainder], (y + cycles*prefix[-1] + prefix[remainder]) % 65536)

def expected(data, oracle):
    if len(data) != 7:
        return 4, b""
    n = int.from_bytes(data[:3], "little")
    if n > 10_000_000:
        return 4, b""
    x, y = struct.unpack("<HH", data[3:])
    return 0, oracle(n, x, y)

# Post-exit OS-accounted peak working set, NOT private allocation/heap/commit.
# Separate untimed processes, no sampling interrupts in latency observations.
# OS/CPython implementations may not preserve memory counters after exit;
# if this test fails or a positive control is not distinguishable, no result.
class MemoryCounters(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in (
        "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
        "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage", "QuotaNonPagedPoolUsage",
        "PagefileUsage", "PeakPagefileUsage")]

def query_peak(cmd, data=b"", status=0, expected_out=b"", cwd=None):
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, cwd=cwd) as proc:
        out, err = proc.communicate(data, timeout=3)
        if proc.returncode != status or out != expected_out:
            raise RuntimeError(f"Untimed memory probe output/status mismatch: {proc.returncode}")
        query = ctypes.WinDLL("psapi", use_last_error=True).GetProcessMemoryInfo
        query.argtypes = (wintypes.HANDLE, ctypes.POINTER(MemoryCounters), wintypes.DWORD)
        query.restype = wintypes.BOOL
        counters = MemoryCounters()
        counters.cb = ctypes.sizeof(counters)
        # Retain the exact child handle until query returns; never re-open PID.
        if not query(wintypes.HANDLE(int(proc._handle)), ctypes.byref(counters), counters.cb):
            return {"error": ctypes.get_last_error(), "method": "post-exit GetProcessMemoryInfo"}
        v = counters.PeakWorkingSetSize
        return {"peak_working_set_bytes": v, "method": "post-exit GetProcessMemoryInfo"} if v else {"error": "zero peak"}

def memory_probe(executables, oracles, seeds):
    info = {"method": "Separate post-exit OS-accounted peak working set; includes mapped/shared pages, not heap or private allocation."}
    try:
        def control(size):
            cmd = [sys.executable, "-c", "import sys; b=bytearray(int(sys.argv[1])); b[::4096]=b'X'*(len(b)//4096); sys.stdout.buffer.write(str(len(b)).encode())", str(size)]
            return query_peak(cmd, expected_out=str(size).encode())
        controls = {"base": [control(0) for _ in range(2)], "touch_16MiB": [control(16*1024*1024) for _ in range(2)]}
        info["controls"] = controls
        if any("peak_working_set_bytes" not in v for values in controls.values() for v in values):
            info["status"] = "unavailable: OS post-exit query did not return a positive peak for every control"
            return info
        if min(v["peak_working_set_bytes"] for v in controls["touch_16MiB"]) - max(v["peak_working_set_bytes"] for v in controls["base"]) < 8*1024*1024:
            info["status"] = "unavailable: peak counter did not separate positive control"
            return info
        x, y = seeds[0]
        data = payload(SIZES[-1], x, y)
        results = {}
        for label, arms in executables.items():
            status, out = expected(data, oracles[label])
            results[label] = {}
            for arm, exe in arms.items():
                results[label][arm] = [query_peak([str(exe)], data, status, out, exe.parent) for _ in range(3)]
        info["raw"] = results
        if any("peak_working_set_bytes" not in v for arms in results.values() for values in arms.values() for v in values):
            info["status"] = "unavailable: not all benchmark probes returned a positive peak"
            return info
        info["status"] = "exploratory: platform controls passed, separate untimed probes only"
        info["median_peak_working_set_bytes"] = {
            label: {arm: statistics.median(v["peak_working_set_bytes"] for v in values)
                    for arm, values in arms.items()} for label, arms in results.items()}
        return info
    except (OSError, RuntimeError, AttributeError, subprocess.SubprocessError) as err:
        info["status"] = "unavailable: " + str(err)
        return info

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--candidate-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--confirm-recurrence", action="store_true", help="15 instead of 7 rounds for original workload")
    args = parser.parse_args()
    root = args.candidate_root.resolve(strict=True)
    actual = subprocess.check_output(["git","-C",str(root),"rev-parse","HEAD"],text=True).strip()
    if actual != CANDIDATE:
        raise RuntimeError("Unexpected candidate checkout")
    manifest_path = HERE / "paired-fixed-inputs.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["selected_iteration_counts"] != list(SIZES):
        raise AssertionError("Unexpected prior fixed counts")
    original = manifest["results"]["runelle-bootstrap-native"]
    seeds = [(r["seed_x"], r["seed_y"]) for r in original["0"]["samples"]]
    if len(seeds) != 7 or any([(r["seed_x"],r["seed_y"]) for r in original[str(n)]["samples"]] != seeds for n in SIZES):
        raise AssertionError("Unexpected fixed seed sequence")
    # Independent check of cycle shortcut versus plain iteration on short inputs.
    for sx, sy in set(seeds):
        x, y = sx, sy
        for n in range(129):
            if branch_oracle(n,sx,sy) != struct.pack("<HH",x,y):
                raise AssertionError("Branch oracle mismatch")
            x = (25173*x+13849) % 65536
            y = (y + (x if x < 32768 else -x)) % 65536
    oracles = {"recurrence": recurrence_oracle, "branch-reduction": branch_oracle}
    sources = {"recurrence": (HERE/"runtime-loop-mut.runelle", HERE/"runtime-loop.c", HERE/"runtime-loop.rs"),
               "branch-reduction": (HERE/"runtime-branch.runelle", HERE/"runtime-branch.c", HERE/"runtime-branch.rs")}
    rounds = {"recurrence": 15 if args.confirm_recurrence else 7, "branch-reduction": 7}
    checks = 0
    results, schedule, pilot, code, build_commands, guard_tests = {}, [], [], {}, {}, []
    rng = random.Random(manifest["random_seed"])
    link, sdk = discover_msvc()
    with tempfile.TemporaryDirectory(prefix="runelle-two-workloads-") as tmp:
        work = Path(tmp)
        bootstrap_dir = work/"bootstrap"
        bootstrap_dir.mkdir()
        rec_exe, bootstrap = build_toolchain(bootstrap_dir,link,sdk,source_root=root,source=sources["recurrence"][0])
        if not bootstrap["stage2_stage3_pe_equal"] or bootstrap["fixture_blob_sha256"] != "90e258d43380a32229b4a91ce18e28eb93cdb06e40f0fe8a0646c8288c782221":
            raise AssertionError("Expected exact #70 original fixture or bootstrap PE parity absent")
        branch_src = sources["branch-reduction"][0].read_bytes()
        branch_exe, branch_blob = compile_fixture(work,branch_src,"branch",root,link,sdk)
        r_exes = {"recurrence": rec_exe, "branch-reduction": branch_exe}
        blobs = {"recurrence": (bootstrap_dir/"fixture.bin").read_bytes(), "branch-reduction": branch_blob}
        executables = {}
        for label,(src,c,rust) in sources.items():
            code[label] = {"runelle": descriptor(r_exes[label],blobs[label],src.read_bytes(),instruction=TRAP_INSTRUCTION)}
            sites = code[label]["runelle"]["static_decode"]["sites"]
            if sites.get("get",0) or sites.get("put",0) or sites.get("read") != 2 or sites.get("write") != 4:
                raise AssertionError("Unexpected semantic services")
            d = work/label
            d.mkdir()
            cexe,rexe=d/"c.exe",d/"rust.exe"
            cc=["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c),"/Fo"+str(d/"c.obj"),"/Fe"+str(cexe)]
            rc=["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(rust),"-o",str(rexe)]
            child(cc,cwd=d)
            child(rc,cwd=d)
            executables[label]={"runelle":r_exes[label],"c-msvc":cexe,"rust":rexe}
            for arm,exe,s in [("c-msvc",cexe,c),("rust",rexe,rust)]:
                code[label][arm]={"source_sha256":sha256(s),"pe_sha256":sha256(exe),"pe_bytes":exe.stat().st_size}
            build_commands[label]={"c":cc,"rust":rc}
            for case in manifest["preflight_cases"]:
                data=bytes.fromhex(case["input_hex"])
                status,out=expected(data,oracles[label])
                if status!=case["status"] or (label=="recurrence" and out!=bytes.fromhex(case["expected_hex"])):
                    raise AssertionError("Old manifest mismatch")
                for exe in executables[label].values():
                    checked_exec(exe,data,status,out)
                    checks+=1
            # Highest legal count and both sides of the actual loop fuel guard.
            data=payload(10_000_000,65535,1)
            status,out=expected(data,oracles[label])
            for exe in executables[label].values():
                checked_exec(exe,data,status,out)
                checks+=1
            guard_src=src.read_bytes().replace(b"limit 10000000",b"limit 1",1)
            ge,gb=compile_fixture(work,guard_src,label+"-guard",root,link,sdk)
            g=descriptor(ge,gb,guard_src,instruction=TRAP_INSTRUCTION,limit=1)
            for n,status in [(1,0),(2,6)]:
                data=payload(n,123,456)
                out=oracles[label](n,123,456) if status==0 else b""
                checked_exec(ge,data,status,out)
                checks+=1
                guard_tests.append({"workload":label,"input_hex":data.hex(),"status":status,"out":out.hex(),"raw_sha256":g["raw_sha256"]})
        # Pilot fixed counts, do not choose workload-specific winner-favoring sizes.
        for label in sources:
            for n in SIZES[1:]:
                data=payload(n,*seeds[0])
                status,out=expected(data,oracles[label])
                order=list(ARMS); rng.shuffle(order)
                for arm in order:
                    ms=checked_exec(executables[label][arm],data,status,out); checks+=1
                    pilot.append({"workload":label,"iterations":n,"arm":arm,"ms":ms,"input_hex":data.hex()})
                    if ms>500:
                        raise RuntimeError("Fixed pilot exceeds budget; don't adapt workload selection")
        raw={label:{str(n):{arm:[] for arm in ARMS} for n in SIZES} for label in sources}
        for trial in range(max(rounds.values())):
            x,y=seeds[trial%len(seeds)]
            tasks=[(label,n) for label in sources if trial<rounds[label] for n in SIZES]
            rng.shuffle(tasks)
            for label,n in tasks:
                data=payload(n,x,y)
                status,out=expected(data,oracles[label])
                order=list(ARMS)
                # Cyclic order rotated across rounds/size and workload; random
                # task order, each arm tested once in one block.
                k=(trial+SIZES.index(n)+list(sources).index(label))%3
                order=order[k:]+order[:k]
                row={"workload":label,"iterations":n,"round":trial,"seed_x":x,"seed_y":y,
                     "input_hex":data.hex(),"expected_hex":out.hex(),"order":order,"ms":{}}
                for arm in order:
                    ms=checked_exec(executables[label][arm],data,status,out)
                    checks+=1
                    raw[label][str(n)][arm].append(ms)
                    row["ms"][arm]=ms
                schedule.append(row)
        for label in sources:
            results[label]={}
            for n in SIZES:
                k=str(n)
                stats={arm:distribution(raw[label][k][arm]) for arm in ARMS}
                rows=[r for r in schedule if r["workload"]==label and r["iterations"]==n]
                comparisons={}
                for peer in ARMS[1:]:
                    delta=[r["ms"][peer]-r["ms"]["runelle"] for r in rows]
                    ratio=[r["ms"][peer]/r["ms"]["runelle"] for r in rows]
                    comparisons[peer]={"median_paired_peer_over_runelle":statistics.median(ratio),
                                       "delta_ms_median":statistics.median(delta),"delta_ms_min":min(delta),
                                       "delta_ms_max":max(delta),"runelle_faster_count":sum(v>0 for v in delta)}
                results[label][k]={"arms":stats,"comparisons":comparisons,
                                  "effective_million_iterations_per_second":{arm:n/(1000*stats[arm]["median_ms"]) for arm in ARMS} if n else None}
        mem=memory_probe(executables,oracles,seeds)
    result={"protocol":"windows-native-two-workloads-v1","candidate_sha":actual,"harness_git":metadata(["git","rev-parse","HEAD"]),
            "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                    "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion"),"logical_cpus":os.cpu_count()},
            "toolchains":{"node":metadata(["node","--version"]),"rust":metadata(["rustc","--version","--verbose"]),
                          "msvc":metadata(["cl.exe","/Bv"]),"link":link,"kernel32":sdk},
            "manifest_sha256":sha256(manifest_path),"seeds":seeds,"sizes":SIZES,"rounds":rounds,
            "correctness_checks":checks,"guard_tests":guard_tests,"pilot":pilot,"code":code,
            "bootstrap":bootstrap,"build_commands":build_commands,"schedule":schedule,"results":results,"memory":mem,
            "limitations":["Exact experimental compiler and two distinct checked workloads; not v1.0.0 general performance.",
                           "Fresh-process end-to-end includes launch and I/O; n=0 separate startup control.",
                           "No kernel-only timing or cross-host comparison. Hosted VM noise; p95 with seven or 15 samples is max.",
                           "Memory if reported is exploratory OS-accounted working set, not allocator or private footprint."]}
    args.output.write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print("TWO_WORKLOADS_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("TWO_WORKLOADS_BENCHMARK_JSON_END")

if __name__=="__main__":
    main()
