"""Paired pinned native codegen comparison, two unchanged dynamic workloads."""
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

HERE=Path(__file__).resolve().parent
p=runpy.run_path(str(HERE/"bench-two-workloads.py"))
build_toolchain,discover_msvc,child=p["build_toolchain"],p["discover_msvc"],p["child"]
sha256,distribution,metadata=p["sha256"],p["distribution"],p["metadata"]
payload,expected,checked_exec=p["payload"],p["expected"],p["checked_exec"]
compile_fixture=p["compile_fixture"]
TRAP_INSTRUCTION=p["TRAP_INSTRUCTION"]
TRAP_STUB=p["pinned"]["TRAP_STUB"]
decode_sites=p["pinned"]["decode_sites"]
FUSED_GROUP=r"39D00F(?:85|8D).{8}"
FUSED_INSTRUCTION=re.compile(r"(?:"+FUSED_GROUP+r"|"+TRAP_INSTRUCTION.pattern[3:])
REFS={"baseline-70":"3cc3172689d9afa00b0a456f91c5f7b3dd987343","candidate-75":"f9b74372be321e7c8bad0de6ace0bd01acd2e218"}
ARMS=tuple(REFS)+("c-msvc","rust")
SIZES=(0,356800,3568000)

def describe(exe, blob, source, candidate, limit=10_000_000):
    ins=FUSED_INSTRUCTION if candidate else TRAP_INSTRUCTION
    stats=decode_sites(blob,instruction=ins,limit=limit)
    h=blob.hex().upper()
    if len(blob)<26 or blob[12]!=0xe9 or h[34:52]!=TRAP_STUB:
        raise AssertionError("Shared trap or entry jump missing")
    entry=17+int.from_bytes(blob[13:17],"little",signed=True)
    if entry<26 or entry>=len(blob):
        raise AssertionError("Entry jump must bypass trap")
    pc=0
    starts=set()
    targets=[]
    fused=[]
    jz=[]
    jo=[]
    direct_count=0
    while pc<len(blob):
        m=ins.match(h,2*pc)
        if not m:
            raise AssertionError(f"Unknown static instruction at {pc}")
        code=m.group()
        starts.add(pc)
        end=m.end()//2
        if code==TRAP_STUB:
            if pc!=17:
                raise AssertionError("Unexpected trap location")
            stats["sites"]["abort"]=stats["sites"].get("abort",0)+1
        elif code.startswith("0F80"):
            target=end+int.from_bytes(blob[end-4:end],"little",signed=True)
            if target!=17:
                raise AssertionError("JO must target shared trap")
            targets.append(target)
            jo.append(pc)
        elif re.fullmatch(FUSED_GROUP,code):
            target=end+int.from_bytes(blob[end-4:end],"little",signed=True)
            if not candidate or target==17:
                raise AssertionError("Fused compare branch targets trap or unsupported profile")
            targets.append(target)
            fused.append({"offset":pc,"target":target,"kind":"eq-false" if code[6:8]=="85" else "lt-false"})
            direct_count+=1
        elif code.startswith(("E8","E9","0F84","71","79")):
            width=1 if code.startswith(("71","79")) else 4
            target=end+int.from_bytes(blob[end-width:end],"little",signed=True)
            if target==17 or code.startswith("71"):
                raise AssertionError("Unexpected inline overflow or non-JO entry")
            targets.append(target)
            direct_count+=1
            if code.startswith("0F84"):
                jz.append(pc)
        pc=end
    if not jo or any(t not in starts for t in targets):
        raise AssertionError("Direct edge not at decoded boundary")
    if candidate and not fused:
        raise AssertionError("Expected fused compare in candidate")
    if stats["sites"].get("get",0) or stats["sites"].get("put",0):
        raise AssertionError("Unexpected cell service")
    stats.update({"fused_compare_groups":fused,"jz_sites":jz,"jo_sites":jo,"direct_count_excluding_jo":direct_count})
    return {"source_sha256":hashlib.sha256(source).hexdigest(),"raw_sha256":hashlib.sha256(blob).hexdigest(),"raw_bytes":len(blob),
            "pe_sha256":sha256(exe),"pe_bytes":exe.stat().st_size,"stage2_stage3_raw_equal":True,"static_decode":stats}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--baseline-root",required=True,type=Path)
    parser.add_argument("--candidate-root",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    roots=dict(zip(REFS,(args.baseline_root.resolve(strict=True),args.candidate_root.resolve(strict=True))))
    for arm,path in roots.items():
        if subprocess.check_output(["git","-C",str(path),"rev-parse","HEAD"],text=True).strip()!=REFS[arm]:
            raise RuntimeError("Unexpected compiler checkout")
    manifest_path=HERE/"paired-fixed-inputs.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["selected_iteration_counts"]!=list(SIZES):
        raise AssertionError("Unexpected fixed count manifest")
    original=manifest["results"]["runelle-bootstrap-native"]
    seeds=[(r["seed_x"],r["seed_y"]) for r in original["0"]["samples"]]
    if len(seeds)!=7 or any([(r["seed_x"],r["seed_y"]) for r in original[str(n)]["samples"]]!=seeds for n in SIZES):
        raise AssertionError("Unexpected seed sequence")
    oracles={"recurrence":p["recurrence_oracle"],"branch-reduction":p["branch_oracle"]}
    sources={"recurrence":(HERE/"runtime-loop-mut.runelle",HERE/"runtime-loop.c",HERE/"runtime-loop.rs"),
             "branch-reduction":(HERE/"runtime-branch.runelle",HERE/"runtime-branch.c",HERE/"runtime-branch.rs")}
    expected_source={"recurrence":"7adce8e6e123c4331feb7c17f073c486273a43a94741550b1ddc0eeab5093fe5",
                     "branch-reduction":"b358477c643cde24c7ce2c0b13f57db6a55ca235c17f9e1b035d038bdb4ccc21"}
    expected_baseline={"recurrence":"90e258d43380a32229b4a91ce18e28eb93cdb06e40f0fe8a0646c8288c782221",
                       "branch-reduction":"de631df22075ac78ff65e8811c0ccd44e78e026d89bf6223202ed18dbf96c1cb"}
    for label,(src,_,_) in sources.items():
        if sha256(src)!=expected_source[label]:
            raise AssertionError("Workload source changed")
    link,sdk=discover_msvc()
    rng=random.Random(manifest["random_seed"])
    checks=0
    code={label:{} for label in sources}
    exes={label:{} for label in sources}
    bootstrap,guard_tests,schedule,commands,results={},{},[],{},{}
    with tempfile.TemporaryDirectory(prefix="runelle-paired-fused-branch-") as tmp:
        work=Path(tmp)
        for arm,source_root in roots.items():
            d=work/arm
            (d/"bootstrap").mkdir(parents=True)
            rec,details=build_toolchain(d/"bootstrap",link,sdk,source_root=source_root,source=sources["recurrence"][0])
            if not details["stage2_stage3_pe_equal"]:
                raise AssertionError("Bootstrap PE parity absent")
            bootstrap[arm]=details
            branch,blob=compile_fixture(d,sources["branch-reduction"][0].read_bytes(),"branch",source_root,link,sdk)
            each={"recurrence":(rec,(d/"bootstrap"/"fixture.bin").read_bytes()),"branch-reduction":(branch,blob)}
            for label,(exe,blob) in each.items():
                src=sources[label][0].read_bytes()
                desc=describe(exe,blob,src,arm=="candidate-75")
                if arm=="baseline-70" and desc["raw_sha256"]!=expected_baseline[label]:
                    raise AssertionError("Baseline fixture differs from verified output")
                exes[label][arm]=exe
                code[label][arm]=desc
                guard_src=src.replace(b"limit 10000000",b"limit 1",1)
                ge,gb=compile_fixture(d,guard_src,label+"-fuel",source_root,link,sdk)
                gd=describe(ge,gb,guard_src,arm=="candidate-75",limit=1)
                guard_tests.setdefault(label,[]).append({"arm":arm,"kind":"fuel","raw_sha256":gd["raw_sha256"]})
                for n,status in [(1,0),(2,6)]:
                    data=payload(n,123,456)
                    out=oracles[label](n,123,456) if status==0 else b""
                    checked_exec(ge,data,status,out);checks+=1
                point=b"  while n {\n"
                if src.count(point)!=1:
                    raise AssertionError("Expected unique while insertion")
                over_src=src.replace(point,point+b"    write(42)\n    set x=add(2147483647,n)\n",1)
                oe,ob=compile_fixture(d,over_src,label+"-overflow",source_root,link,sdk)
                od=describe(oe,ob,over_src,arm=="candidate-75")
                guard_tests[label].append({"arm":arm,"kind":"overflow-prefix","raw_sha256":od["raw_sha256"]})
                for n,status,out in [(0,0,oracles[label](0,123,456)),(1,3,b"*")]:
                    checked_exec(oe,payload(n,123,456),status,out);checks+=1
        for label,(src,c,rust) in sources.items():
            bs=code[label]["baseline-70"]["static_decode"]
            cs=code[label]["candidate-75"]["static_decode"]
            fused=len(cs["fused_compare_groups"])
            if bs["sites"]!=cs["sites"] or len(bs["jo_sites"])!=len(cs["jo_sites"]) or bs["direct_count_excluding_jo"]!=cs["direct_count_excluding_jo"]:
                raise AssertionError("Branch or service counts changed")
            if len(bs["jz_sites"])-len(cs["jz_sites"])!=fused or code[label]["baseline-70"]["raw_bytes"]-code[label]["candidate-75"]["raw_bytes"]!=8*fused:
                raise AssertionError("Expected exactly fused branch substitutions")
            d=work/label
            d.mkdir()
            cexe,rexe=d/"c.exe",d/"rust.exe"
            cc=["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c),"/Fo"+str(d/"c.obj"),"/Fe"+str(cexe)]
            rc=["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(rust),"-o",str(rexe)]
            child(cc,cwd=d);child(rc,cwd=d)
            commands[label]={"c":cc,"rust":rc}
            exes[label].update({"c-msvc":cexe,"rust":rexe})
            for arm,exe,s in [("c-msvc",cexe,c),("rust",rexe,rust)]:
                code[label][arm]={"source_sha256":sha256(s),"pe_sha256":sha256(exe),"pe_bytes":exe.stat().st_size}
            for case in manifest["preflight_cases"]:
                data=bytes.fromhex(case["input_hex"])
                status,out=expected(data,oracles[label])
                if status!=case["status"] or (label=="recurrence" and out!=bytes.fromhex(case["expected_hex"])):
                    raise AssertionError("Unexpected oracle preflight")
                for exe in exes[label].values():
                    checked_exec(exe,data,status,out);checks+=1
            data=payload(10_000_000,65535,1)
            status,out=expected(data,oracles[label])
            for exe in exes[label].values():
                checked_exec(exe,data,status,out);checks+=1
        for trial,(x,y) in enumerate(seeds):
            tasks=[(label,n) for label in sources for n in SIZES]
            rng.shuffle(tasks)
            for label,n in tasks:
                data=payload(n,x,y)
                status,out=expected(data,oracles[label])
                pair=list(REFS)
                if (trial+SIZES.index(n)+list(sources).index(label))%2:
                    pair.reverse()
                refs=["c-msvc","rust"];rng.shuffle(refs)
                groups=[pair,refs];rng.shuffle(groups)
                row={"workload":label,"iterations":n,"round":trial,"seed_x":x,"seed_y":y,
                     "input_hex":data.hex(),"expected_hex":out.hex(),"order":groups,"ms":{}}
                for group in groups:
                    for arm in group:
                        row["ms"][arm]=checked_exec(exes[label][arm],data,status,out);checks+=1
                schedule.append(row)
    for label in sources:
        results[label]={}
        for n in SIZES:
            rows=[r for r in schedule if r["workload"]==label and r["iterations"]==n]
            stats={arm:distribution([r["ms"][arm] for r in rows]) for arm in ARMS}
            comparisons={}
            for peer in ("baseline-70","c-msvc","rust"):
                delta=[r["ms"][peer]-r["ms"]["candidate-75"] for r in rows]
                ratio=[r["ms"][peer]/r["ms"]["candidate-75"] for r in rows]
                comparisons[peer]={"median_paired_peer_over_candidate":statistics.median(ratio),"delta_ms_median":statistics.median(delta),
                                    "delta_ms_min":min(delta),"delta_ms_max":max(delta),"candidate_faster_count":sum(v>0 for v in delta)}
            results[label][str(n)]={"arms":stats,"comparisons":comparisons}
    result={"protocol":"windows-paired-fused-branches-v1","refs":REFS,"harness_git":metadata(["git","rev-parse","HEAD"]),
            "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                    "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion"),"logical_cpus":os.cpu_count()},
            "toolchains":{"node":metadata(["node","--version"]),"rust":metadata(["rustc","--version","--verbose"]),
                          "msvc":metadata(["cl.exe","/Bv"]),"link":link,"kernel32":sdk},
            "manifest_sha256":sha256(manifest_path),"sizes":SIZES,"rounds":7,"correctness_checks":checks,
            "guards":guard_tests,"bootstrap":bootstrap,"code":code,"build_commands":commands,"schedule":schedule,"results":results,
            "limitations":["Exact experimental codegen only; unchanged paired workload sources.",
                           "Same hosted runner, prebuilt processes, interleaved timings include launch and I/O; zero is startup control.",
                           "p95 with seven observations is max; no universal claim or memory measurement in this diagnostic."]}
    args.output.write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print("FUSED_BRANCHES_BENCHMARK_JSON_BEGIN")
    print(json.dumps(result))
    print("FUSED_BRANCHES_BENCHMARK_JSON_END")
if __name__=="__main__":
    main()
