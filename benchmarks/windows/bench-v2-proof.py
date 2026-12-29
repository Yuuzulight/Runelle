"""Fixed, checked same-host #113 proof-compaction pairs. Not production performance."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import runpy
import statistics
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
from bench import discover_msvc, distribution, metadata, sha256
old = runpy.run_path(str(HERE / "bench-two-workloads.py"))
payload, recurrence, branch, expected = old["payload"], old["recurrence_oracle"], old["branch_oracle"], old["expected"]
SIZES = (0, 356800, 3568000)
HEAD = "36a7d4fed7633402916555fd50313f3a0aa08ef8"
ARMS = ("baseline", "candidate")
ORACLES = {"recurrence": recurrence, "branch": branch}

def execute(exe, data, status, expected_out):
    start = time.perf_counter_ns()
    r = subprocess.run([str(exe)], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       cwd=exe.parent, timeout=3)
    ms = (time.perf_counter_ns() - start) / 1_000_000
    if r.returncode != status or r.stdout != expected_out or r.stderr:
        raise AssertionError(f"{exe.name}: {data.hex()} expected {status}/{expected_out.hex()} got {r.returncode}/{r.stdout.hex()}/{r.stderr!r}")
    return ms

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--candidate-root", required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    a=parser.parse_args()
    checkout=a.candidate_root.resolve(strict=True)
    if os.name!="nt" or metadata(["git","-C",str(checkout),"rev-parse","HEAD"]).strip()!=HEAD:
        raise AssertionError("Windows and exact candidate head required")
    manifest_path=HERE/"paired-fixed-inputs.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["selected_iteration_counts"]==list(SIZES)
    original=manifest["results"]["runelle-bootstrap-native"]
    seeds=[(r["seed_x"],r["seed_y"]) for r in original["0"]["samples"]]
    assert len(seeds)==7 and all([(r["seed_x"],r["seed_y"]) for r in original[str(n)]["samples"]]==seeds for n in SIZES)
    # Confirm the shortcut oracles on multiple distinct small inputs.
    for x0,y0 in set(seeds):
        for label,oracle in ORACLES.items():
            x,y=x0,y0
            for n in range(129):
                assert oracle(n,x0,y0)==x.to_bytes(2,"little")+y.to_bytes(2,"little")
                if label=="recurrence":
                    x=(31*x+y)%65536;y=(17*y+x)%65536
                else:
                    x=(25173*x+13849)%65536;y=(y+(x if x<32768 else -x))%65536
    link,sdk=discover_msvc()
    rng=random.Random(manifest["random_seed"])
    checks=0;preflight=[];schedule=[]
    with tempfile.TemporaryDirectory(prefix="runelle-v2-proof-") as tmp:
        work=Path(tmp)
        subprocess.run(["node",str(HERE/"build-v2-proof.js"),str(checkout),str(HERE),str(work),link,sdk],
                       check=True,cwd=work,timeout=240)
        build=json.loads((work/"proof-build.json").read_text(encoding="utf-8"))
        assert build["head"]==HEAD and build["stage2_stage3_raw_equal"] and build["stage2_stage3_pe_equal"]
        exes={}
        for label,record in build["workloads"].items():
            assert label in ORACLES and record["hot_removed"]==record["cold_removed"]==2
            assert record["baseline"]["raw_bytes"]-record["candidate"]["raw_bytes"]==24
            exes[label]={}
            for arm in ARMS:
                exe=Path(record[arm]["exe"])
                assert exe.parent==work and sha256(exe)==record[arm]["pe_sha256"]
                exes[label][arm]=exe
            tests=[bytes.fromhex(c["input_hex"]) for c in manifest["preflight_cases"]]
            tests += [payload(10_000_000,65535,1),b"\x01"]
            for data in tests:
                status,out=expected(data,ORACLES[label])
                for arm in ARMS:
                    execute(exes[label][arm],data,status,out)
                    checks+=1
                preflight.append({"workload":label,"input_hex":data.hex(),"status":status,"expected_hex":out.hex()})
        assert set(exes)==set(ORACLES)
        for trial,(x,y) in enumerate(seeds):
            tasks=[(label,n) for label in ORACLES for n in SIZES];rng.shuffle(tasks)
            for label,n in tasks:
                data=payload(n,x,y);status,out=expected(data,ORACLES[label]);assert status==0
                order=list(ARMS)
                if (trial+SIZES.index(n)+list(ORACLES).index(label))%2:order.reverse()
                row={"workload":label,"iterations":n,"round":trial,"seed_x":x,"seed_y":y,
                     "input_hex":data.hex(),"expected_hex":out.hex(),"status":status,"order":order,"ms":{}}
                for arm in order:
                    row["ms"][arm]=execute(exes[label][arm],data,status,out);checks+=1
                schedule.append(row)
        results={}
        for label in ORACLES:
            results[label]={}
            for n in SIZES:
                rows=[r for r in schedule if r["workload"]==label and r["iterations"]==n]
                assert len(rows)==7
                delta=[r["ms"]["baseline"]-r["ms"]["candidate"] for r in rows]
                ratio=[r["ms"]["baseline"]/r["ms"]["candidate"] for r in rows]
                results[label][str(n)]={"arms":{arm:distribution([r["ms"][arm] for r in rows]) for arm in ARMS},
                                         "median_paired_speedup":statistics.median(ratio),
                                         "delta_ms_median":statistics.median(delta),
                                         "delta_ms_min":min(delta),"delta_ms_max":max(delta),
                                         "candidate_faster_count":sum(d>0 for d in delta)}
        assert len(schedule)==42
        # Store portable names, not transient absolute paths.
        for rec in (build["stage2"],build["stage3"],build["normal3"],build["diagnostic"]):
            rec["exe"]=Path(rec["exe"]).name
        for rec in build["workloads"].values():
            for arm in ARMS:rec[arm]["exe"]=Path(rec[arm]["exe"]).name
    report={"protocol":"windows-native-v2-proof-paired-v1","exact_head":HEAD,
            "harness_git":metadata(["git","-C",str(HERE),"rev-parse","HEAD"]),
            "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                    "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion"),"logical_cpus":os.cpu_count()},
            "toolchain":{"node":metadata(["node","--version"]),"msvc":metadata(["cl.exe","/Bv"]),"link":link,"kernel32":sdk},
            "manifest_sha256":sha256(manifest_path),"seeds":seeds,"sizes":SIZES,"rounds":7,
            "correctness_checks":checks,"build":build,"preflight":preflight,"schedule":schedule,"results":results,
            "limitations":["Experimental checked offline compactor, not integrated in released Runelle.",
                           "Only original recurrence and branch workloads, no RGB timing.",
                           "Fresh-process end-to-end includes launch and I/O. Zero iterations is separate startup control.",
                           "Seven paired samples on a hosted VM; p95 is maximum; no memory or broad performance claim.",
                           "Actual fuel/overflow/order checks already qualified in exact #113 run 52475870254." ]}
    a.output.write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
    print("V2_PROOF_BENCHMARK_JSON_BEGIN");print(json.dumps(report));print("V2_PROOF_BENCHMARK_JSON_END")

if __name__=="__main__":main()
