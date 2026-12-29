"""Masked arithmetic RGB565 synthetic stream, one paired #79/#81 Windows run."""
import argparse
import functools
import json
import os
from pathlib import Path
import random
import re
import runpy
import statistics
import struct
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
p=runpy.run_path(str(HERE/"bench-register-cache.py"))
build_toolchain,discover_msvc,child=p["build_toolchain"],p["discover_msvc"],p["child"]
sha256,distribution,metadata=p["sha256"],p["distribution"],p["metadata"]
payload,expected,checked_exec=p["payload"],p["expected"],p["checked_exec"]
compile_fixture,describe=p["compile_fixture"],p["describe"]
REFS={"baseline-79":"473c10ce236859f924e22774654a37362664b96f",
      "candidate-81":"e2272934c5dd0344ca896884ce4d569a316f9594"}
ARMS=tuple(REFS)+("c-msvc","rust")
SIZES=(0,356800,3568000)
def luma(pixel):
    r=(pixel//2048)%32
    g=(pixel//32)%64
    b=pixel%32
    return (77*(8*r)+150*(4*g)+29*(8*b))//256
@functools.lru_cache(maxsize=8)
def cycle(seed):
    x=seed;seq=[x];prefix=[0]
    for i in range(65536):
        x=(25173*x+13849)%65536
        if x==seed and i!=65535:raise AssertionError("Unexpected short LCG cycle")
        seq.append(x);prefix.append(prefix[-1]+luma(x))
    if x!=seed or len(set(seq[:-1]))!=65536:raise AssertionError("Expected full 65536 cycle")
    return seq,prefix
def oracle(n,x,y):
    seq,prefix=cycle(x);cycles,remainder=divmod(n,65536)
    return struct.pack("<HH",seq[remainder],(y+cycles*prefix[-1]+prefix[remainder])%65536)
CHECKED_OP=re.compile(r"(?:05|2D|69C0).{8}|(?:01|29)(?:D0|D8|F0|F8)|0FAF(?:C2|C3|C6|C7)")
def checked_sites(desc):
    # Exact emitted operations and whether their next decoded operation is JO.
    ops=desc["static_decode"]["hot_loop"]["decoded"]
    return [{"op":r["hex"],"offset":r["offset"],
             "guarded":i+1<len(ops) and ops[i+1]["hex"].startswith("0F80")}
            for i,r in enumerate(ops) if CHECKED_OP.fullmatch(r["hex"])]
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--baseline-root",required=True,type=Path)
    parser.add_argument("--candidate-root",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    roots=dict(zip(REFS,(args.baseline_root.resolve(strict=True),args.candidate_root.resolve(strict=True))))
    for arm,root in roots.items():
        if subprocess.check_output(["git","-C",str(root),"rev-parse","HEAD"],text=True).strip()!=REFS[arm]:
            raise RuntimeError("Unexpected compiler checkout")
    manifest_path=HERE/"paired-fixed-inputs.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["selected_iteration_counts"]!=list(SIZES):raise AssertionError("Unexpected fixed counts")
    original=manifest["results"]["runelle-bootstrap-native"]
    seeds=[(r["seed_x"],r["seed_y"]) for r in original["0"]["samples"]]
    if len(seeds)!=7 or any([(r["seed_x"],r["seed_y"]) for r in original[str(n)]["samples"]]!=seeds for n in SIZES):
        raise AssertionError("Unexpected fixed seeds")
    for sx,sy in set(seeds):
        x,y=sx,sy
        for n in range(129):
            if oracle(n,sx,sy)!=struct.pack("<HH",x,y):raise AssertionError("Cycle oracle mismatch")
            x=(25173*x+13849)%65536
            # Direct packed-bit calculation, independent of division-based formula.
            y=(y+(((x>>11)&31)*616+((x>>5)&63)*600+(x&31)*232)//256)%65536
    src,c,rust=(HERE/"runtime-rgb565.runelle",HERE/"runtime-rgb565.c",HERE/"runtime-rgb565.rs")
    source=src.read_bytes()
    link,sdk=discover_msvc()
    rng=random.Random(manifest["random_seed"])
    checks=0;code={};bootstrap={};exes={};guards=[];schedule=[];results={};pilot=[]
    with tempfile.TemporaryDirectory(prefix="runelle-rgb565-") as tmp:
        work=Path(tmp)
        for arm,root in roots.items():
            d=work/arm;(d/"bootstrap").mkdir(parents=True)
            exe,details=build_toolchain(d/"bootstrap",link,sdk,source_root=root,source=src)
            if not details["stage2_stage3_pe_equal"]:raise AssertionError("Missing bootstrap PE parity")
            bootstrap[arm]=details
            blob=(d/"bootstrap"/"fixture.bin").read_bytes()
            code[arm]=describe(exe,blob,source,True) # both compilers support exact cache ABI
            exes[arm]=exe
            for kind,guard_source,limit,cases in [
                ("fuel",source.replace(b"limit 10000000",b"limit 1",1),1,
                 [(1,0,oracle(1,123,456)),(2,6,b"")]),
                ("overflow-prefix",source.replace(b"  while n {\n",b"  while n {\n    write(42)\n    set x=add(2147483647,n)\n",1),10_000_000,
                 [(0,0,oracle(0,123,456)),(1,3,b"*")])]:
                ge,gb=compile_fixture(d,guard_source,kind,root,link,sdk)
                gd=describe(ge,gb,guard_source,True,limit=limit)
                for n,status,out in cases:
                    checked_exec(ge,payload(n,123,456),status,out);checks+=1
                guards.append({"arm":arm,"kind":kind,"raw_sha256":gd["raw_sha256"]})
        bs,cs=(code[a]["static_decode"] for a in REFS)
        if bs["sites"]!=cs["sites"] or bs["tick_sites"]!=cs["tick_sites"] or bs["direct_count_excluding_jo"]!=cs["direct_count_excluding_jo"]:
            raise AssertionError("Unexpected semantic service/branch change")
        before,after=(checked_sites(code[a]) for a in REFS)
        omissions=[]
        if [r["op"] for r in before]!=[r["op"] for r in after]:
            raise AssertionError("Unexpected arithmetic op sequence change")
        for b,a in zip(before,after):
            if not b["guarded"]:raise AssertionError("Unexpected unguarded baseline checked operation")
            if not a["guarded"]:omissions.append({"op":b["op"],"baseline_offset":b["offset"],"candidate_offset":a["offset"]})
        omission_ops=[r["op"] for r in omissions]
        expected_omissions=["69C068020000","69C058020000","01D0","69C0E8000000","01D0"]
        if not omissions:
            perform_timing=False
        elif omission_ops!=expected_omissions or len(bs["jo_sites"])-len(cs["jo_sites"])!=5 or code["baseline-79"]["raw_bytes"]-code["candidate-81"]["raw_bytes"]!=30:
            raise AssertionError(f"Unexpected proof changes {omission_ops}")
        else:
            if (code["baseline-79"]["raw_bytes"],code["candidate-81"]["raw_bytes"],len(bs["jo_sites"]),len(cs["jo_sites"]))!=(789,759,13,8):
                raise AssertionError("Native output differs from independent source preflight")
            perform_timing=True
        cexe,rexe=work/"c.exe",work/"rust.exe"
        cc=["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c),"/Fo"+str(work/"c.obj"),"/Fe"+str(cexe)]
        rc=["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(rust),"-o",str(rexe)]
        child(cc,cwd=work);child(rc,cwd=work)
        exes.update({"c-msvc":cexe,"rust":rexe})
        for arm,exe,s in [("c-msvc",cexe,c),("rust",rexe,rust)]:
            code[arm]={"source_sha256":sha256(s),"pe_sha256":sha256(exe),"pe_bytes":exe.stat().st_size}
        for case in manifest["preflight_cases"]:
            data=bytes.fromhex(case["input_hex"]);status,out=expected(data,oracle)
            if status!=case["status"]:raise AssertionError("Unexpected preflight status")
            for exe in exes.values():
                checked_exec(exe,data,status,out);checks+=1
        data=payload(10_000_000,65535,1);status,out=expected(data,oracle)
        for exe in exes.values():
            checked_exec(exe,data,status,out);checks+=1
        # If no meaningful raw proof changes, stop after correctness; don't time.
        if perform_timing:
            for n in SIZES[1:]:
                data=payload(n,*seeds[0]);status,out=expected(data,oracle)
                order=list(ARMS);rng.shuffle(order)
                for arm in order:
                    ms=checked_exec(exes[arm],data,status,out);checks+=1
                    pilot.append({"iterations":n,"arm":arm,"ms":ms})
                    if ms>500:raise RuntimeError("Fixed pilot exceeds time budget")
            for trial,(x,y) in enumerate(seeds):
                sizes=list(SIZES);rng.shuffle(sizes)
                for n in sizes:
                    data=payload(n,x,y);status,out=expected(data,oracle)
                    pair=list(REFS)
                    if (trial+SIZES.index(n))%2:pair.reverse()
                    peers=["c-msvc","rust"];rng.shuffle(peers)
                    groups=[pair,peers];rng.shuffle(groups)
                    row={"iterations":n,"round":trial,"seed_x":x,"seed_y":y,"input_hex":data.hex(),"expected_hex":out.hex(),"order":groups,"ms":{}}
                    for group in groups:
                        for arm in group:
                            row["ms"][arm]=checked_exec(exes[arm],data,status,out);checks+=1
                    schedule.append(row)
    if perform_timing:
        for n in SIZES:
            rows=[r for r in schedule if r["iterations"]==n]
            stats={arm:distribution([r["ms"][arm] for r in rows]) for arm in ARMS}
            comp={}
            for peer in ("baseline-79","c-msvc","rust"):
                delta=[r["ms"][peer]-r["ms"]["candidate-81"] for r in rows]
                ratio=[r["ms"][peer]/r["ms"]["candidate-81"] for r in rows]
                comp[peer]={"median_paired_peer_over_candidate":statistics.median(ratio),"delta_ms_median":statistics.median(delta),
                            "delta_ms_min":min(delta),"delta_ms_max":max(delta),"candidate_faster_count":sum(v>0 for v in delta)}
            results[str(n)]={"arms":stats,"comparisons":comp}
    result={"protocol":"windows-rgb565-masked-expression-v1","refs":REFS,"harness_git":metadata(["git","rev-parse","HEAD"]),
            "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                     "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion"),"logical_cpus":os.cpu_count()},
            "toolchains":{"node":metadata(["node","--version"]),"rust":metadata(["rustc","--version","--verbose"]),
                          "msvc":metadata(["cl.exe","/Bv"]),"link":link,"kernel32":sdk},
            "zig_on_path":__import__("shutil").which("zig"),"source_sha256":sha256(src),
            "manifest_sha256":sha256(manifest_path),"sizes":SIZES,"rounds":7 if perform_timing else 0,
            "correctness_checks":checks,"guards":guards,"bootstrap":bootstrap,"code":code,
            "proof_omissions":omissions,"baseline_checked_sites":before,"candidate_checked_sites":after,
            "build_commands":{"c":cc,"rust":rc},"pilot":pilot,"schedule":schedule,"results":results,
            "limitations":["Synthetic generated RGB565 luminance checksum, not image file conversion throughput.",
                           "Identical source and fixed inputs, experimental compiler only; exact five safe local proof omissions.",
                           "Prebuilt fresh processes after preflight, zero count startup control; no persistent warm process or launch-subtracted timing.",
                           "Shared hosted VM, p95 seven samples is maximum; no universal competitor claim."]}
    args.output.write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print("RGB565_BENCHMARK_JSON_BEGIN");print(json.dumps(result));print("RGB565_BENCHMARK_JSON_END")
if __name__=="__main__":
    main()
