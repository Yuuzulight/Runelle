"""Opt-in 4-language comparison, pinned safe Zig release and exact #81."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import random
import runpy
import stat
import subprocess
import tempfile
import time
import urllib.request
import zipfile

HERE=Path(__file__).resolve().parent
p=runpy.run_path(str(HERE/"bench-rgb565.py"))
cache=p["p"]
runtime=cache["p"]
build_toolchain,discover_msvc,child=p["build_toolchain"],p["discover_msvc"],p["child"]
sha256,distribution,metadata=p["sha256"],p["distribution"],p["metadata"]
payload,expected,checked_exec=p["payload"],p["expected"],p["checked_exec"]
compile_fixture,describe=p["compile_fixture"],p["describe"]
CANDIDATE="e2272934c5dd0344ca896884ce4d569a316f9594"
ZIG_URL="https://ziglang.org/download/0.17.1/zig-x86_64-windows-0.17.1.zip"
ZIG_DIGEST="b03f477a1943673e02aca0f570e8030dffd536ce1f45cbc4d3326ec31159562e"
ZIG_BYTES=100343666
SIZES=(0,356800,3568000)
ARMS=("runelle","c-msvc","rust","zig-safe")
EXPECTED_RAW={"recurrence":"b1ab22e90bfc48e3b1396b165aa514aadb7d04e888d25f41fd92d66795a16b3e",
              "branch-reduction":"6df72ee0a3ff21448fe7466e65b99ca07404c92c3c110e6a9cc38797ae83ffc2",
              "rgb565":"140c25d42c19a1a5ea42770da0ac677521464368d014744b9f67175a57a1923e"}
def prepare_zig(work):
    # Official direct tagged archive, one bounded download. Fail closed:
    # never execute if length/hash/archive member validation fails.
    archive=work/"zig.zip"
    sha=hashlib.sha256()
    count=0
    deadline=time.monotonic()+100
    request=urllib.request.Request(ZIG_URL,headers={"User-Agent":"Runelle-reproducible-compiler-benchmark/1"})
    with urllib.request.urlopen(request,timeout=20) as response, archive.open("wb") as out:
        if response.geturl()!=ZIG_URL:
            raise RuntimeError("Unexpected Zig download redirect")
        while True:
            if time.monotonic()>deadline:raise RuntimeError("Zig download exceeded total budget")
            block=response.read(1024*1024)
            if not block:break
            count+=len(block)
            if count>ZIG_BYTES:raise RuntimeError("Unexpected Zig archive size")
            sha.update(block);out.write(block)
    if count!=ZIG_BYTES or sha.hexdigest()!=ZIG_DIGEST:
        raise RuntimeError("Zig archive checksum/length verification failed")
    d=work/"zig"
    d.mkdir()
    with zipfile.ZipFile(archive) as z:
        infos=z.infolist()
        if len(infos)>50000 or sum(i.file_size for i in infos)>1500*1024*1024:
            raise RuntimeError("Unexpected Zig archive expansion budget")
        rootname="zig-x86_64-windows-0.17.1"
        seen=set()
        for info in infos:
            n=info.filename
            parts=PurePosixPath(n).parts
            if not parts or parts[0]!=rootname or "\\" in n or n.startswith("/") or ":" in n or ".." in parts or stat.S_ISLNK(info.external_attr>>16):
                raise RuntimeError("Unsafe/unexpected Zig zip member")
            normalized="/".join(parts).lower()
            if normalized in seen:raise RuntimeError("Duplicate Zig archive member")
            seen.add(normalized)
        z.extractall(d)
    exe=d/"zig-x86_64-windows-0.17.1"/"zig.exe"
    if not exe.is_file():raise RuntimeError("Missing Zig executable")
    version=subprocess.check_output([str(exe),"version"],text=True,timeout=15).strip()
    if version!="0.17.1":raise RuntimeError(f"Unexpected Zig version {version}")
    help_result=subprocess.run([str(exe),"build-exe","--help"],capture_output=True,text=True,timeout=15)
    help_text=help_result.stdout+help_result.stderr
    if help_result.returncode or not all(x in help_text for x in ("-O","safe","-target","-femit-bin","-mcpu")):
        raise RuntimeError("Pinned Zig build-exe does not document required safe flags")
    return exe,{"version":version,"archive_url":ZIG_URL,"archive_sha256":sha.hexdigest(),"archive_bytes":count,
                "help_sha256":hashlib.sha256(help_text.encode("utf-8")).hexdigest(),
                "help_relevant_lines":[l for l in help_text.splitlines() if any(k in l for k in ("-O","safe","-target","-femit-bin","-mcpu","-L","-l"))][:60],
                "exe_sha256":sha256(exe)}
def zig_command(zig, src, exe, sdk):
    # Actual release-safe 0.17.1 mode is -Osafe (not obsolete ReleaseSafe).
    return [str(zig),"build-exe",str(src),"-Osafe","-target","x86_64-windows-msvc","-mcpu=baseline",
            "-L",str(Path(sdk).parent),"-lkernel32","-femit-bin="+str(exe)]
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--candidate-root",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    root=args.candidate_root.resolve(strict=True)
    actual=subprocess.check_output(["git","-C",str(root),"rev-parse","HEAD"],text=True).strip()
    if actual!=CANDIDATE:raise RuntimeError("Unexpected exact #81 checkout")
    manifest_path=HERE/"paired-fixed-inputs.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["selected_iteration_counts"]!=list(SIZES):raise AssertionError("Unexpected fixed counts")
    original=manifest["results"]["runelle-bootstrap-native"]
    seeds=[(r["seed_x"],r["seed_y"]) for r in original["0"]["samples"]]
    if len(seeds)!=7 or any([(r["seed_x"],r["seed_y"]) for r in original[str(n)]["samples"]]!=seeds for n in SIZES):
        raise AssertionError("Unexpected seed sequence")
    sources={"recurrence":(HERE/"runtime-loop-mut.runelle",HERE/"runtime-loop.c",HERE/"runtime-loop.rs",HERE/"runtime-loop.zig"),
             "branch-reduction":(HERE/"runtime-branch.runelle",HERE/"runtime-branch.c",HERE/"runtime-branch.rs",HERE/"runtime-branch.zig"),
             "rgb565":(HERE/"runtime-rgb565.runelle",HERE/"runtime-rgb565.c",HERE/"runtime-rgb565.rs",HERE/"runtime-rgb565.zig")}
    oracles={"recurrence":runtime["recurrence_oracle"],"branch-reduction":runtime["branch_oracle"],"rgb565":p["oracle"]}
    link,sdk=discover_msvc()
    rng=random.Random(manifest["random_seed"])
    checks=0;code={};exes={};commands={};guard_tests=[];pilot=[];schedule=[];results={}
    with tempfile.TemporaryDirectory(prefix="runelle-four-language-") as tmp:
        work=Path(tmp)
        # Download/validate toolchain before building or starting any performance sample.
        zig,zig_meta=prepare_zig(work)
        print("Verified official Zig 0.17.1 SHA256",zig_meta["archive_sha256"],flush=True)
        (work/"bootstrap").mkdir()
        rec,bootstrap=build_toolchain(work/"bootstrap",link,sdk,source_root=root,source=sources["recurrence"][0])
        if not bootstrap["stage2_stage3_pe_equal"]:raise AssertionError("Missing bootstrap PE parity")
        r_exes={"recurrence":rec}
        blobs={"recurrence":(work/"bootstrap"/"fixture.bin").read_bytes()}
        for label in ("branch-reduction","rgb565"):
            r_exes[label],blobs[label]=compile_fixture(work,sources[label][0].read_bytes(),label,root,link,sdk)
        for label,(src,c,rust,zsrc) in sources.items():
            desc=describe(r_exes[label],blobs[label],src.read_bytes(),True)
            if desc["raw_sha256"]!=EXPECTED_RAW[label]:raise AssertionError("Exact fixture bytes differ from prior #81 evidence")
            code[label]={"runelle":desc}
            d=work/label/"native"
            d.mkdir(parents=True)
            cexe,rexe,zexe=d/"c.exe",d/"rust.exe",d/"zig.exe"
            cc=["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c),"/Fo"+str(d/"c.obj"),"/Fe"+str(cexe)]
            rc=["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(rust),"-o",str(rexe)]
            zc=zig_command(zig,zsrc,zexe,sdk)
            child(cc,cwd=d);child(rc,cwd=d);child(zc,cwd=d)
            commands[label]={"c":cc,"rust":rc,"zig":zc}
            exes[label]={"runelle":r_exes[label],"c-msvc":cexe,"rust":rexe,"zig-safe":zexe}
            for arm,exe,source in [("c-msvc",cexe,c),("rust",rexe,rust),("zig-safe",zexe,zsrc)]:
                code[label][arm]={"source_sha256":sha256(source),"pe_sha256":sha256(exe),"pe_bytes":exe.stat().st_size}
            for case in manifest["preflight_cases"]:
                data=bytes.fromhex(case["input_hex"]);status,out=expected(data,oracles[label])
                if status!=case["status"] or (label=="recurrence" and out!=bytes.fromhex(case["expected_hex"])):
                    raise AssertionError("Unexpected preflight oracle status/output")
                for exe in exes[label].values():
                    checked_exec(exe,data,status,out);checks+=1
            data=payload(10_000_000,65535,1);status,out=expected(data,oracles[label])
            for exe in exes[label].values():
                checked_exec(exe,data,status,out);checks+=1
            # Runelle-specific explicit fuel budget; peer loops operate on the
            # same validated count, but have no language-wide fuel feature.
            fuel_src=src.read_bytes().replace(b"limit 10000000",b"limit 1",1)
            ge,gb=compile_fixture(work,fuel_src,label+"-fuel",root,link,sdk)
            gd=describe(ge,gb,fuel_src,True,limit=1)
            for n,status in [(1,0),(2,6)]:
                data=payload(n,123,456);out=oracles[label](n,123,456) if status==0 else b""
                checked_exec(ge,data,status,out);checks+=1
            guard_tests.append({"arm":"runelle","workload":label,"kind":"fuel","raw_sha256":gd["raw_sha256"]})
        # Independent deterministic fault witness for every language, untimed.
        # Preserve already-written prefix then trigger checked overflow.
        label="rgb565";src,c,rust,zsrc=sources[label]
        point=b"  while n {\n"
        rsrc=src.read_bytes()
        assert rsrc.count(point)==1
        oe,ob=compile_fixture(work,rsrc.replace(point,point+b"    write(42)\n    set x=add(2147483647,n)\n",1),"overflow",root,link,sdk)
        od=describe(oe,ob,rsrc.replace(point,point+b"    write(42)\n    set x=add(2147483647,n)\n",1),True)
        faults={"runelle":oe}
        c_point="    while (n > 0) {\n"
        c_text=c.read_text(encoding="utf-8")
        assert c_text.count(c_point)==1
        c_fault=work/"c-fault.c"
        c_fault.write_text(c_text.replace(c_point,c_point+"        if (fputc(42, stdout) == EOF || fflush(stdout) != 0) return 3;\n        x = checked((int64_t)INT32_MAX + n);\n",1),encoding="utf-8")
        cfe=work/"c-fault.exe"
        child(["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c_fault),"/Fo"+str(work/"c-fault.obj"),"/Fe"+str(cfe)],cwd=work)
        faults["c-msvc"]=cfe
        r_point="    while n > 0 {\n"
        r_text=rust.read_text(encoding="utf-8");assert r_text.count(r_point)==1
        r_fault=work/"rust-fault.rs"
        r_fault.write_text(r_text.replace(r_point,r_point+"        { let mut out = io::stdout().lock(); if out.write_all(&[42]).and_then(|_|out.flush()).is_err() { process::exit(3); } }\n        x = checked(i32::MAX.checked_add(n));\n",1),encoding="utf-8")
        rfe=work/"rust-fault.exe"
        child(["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(r_fault),"-o",str(rfe)],cwd=work)
        faults["rust"]=rfe
        z_text=zsrc.read_text(encoding="utf-8");assert z_text.count(c_point)==1
        z_fault=work/"zig-fault.zig"
        z_fault.write_text(z_text.replace(c_point,c_point+"        writeByte(42);\n        x = add(2147483647,n);\n",1),encoding="utf-8")
        zfe=work/"zig-fault.exe"
        child(zig_command(zig,z_fault,zfe,sdk),cwd=work);faults["zig-safe"]=zfe
        for arm,exe in faults.items():
            for n,status,out in [(0,0,oracles[label](0,123,456)),(1,3,b"*")]:
                checked_exec(exe,payload(n,123,456),status,out);checks+=1
            guard_tests.append({"arm":arm,"workload":label,"kind":"overflow-prefix","pe_sha256":sha256(exe)})
        print("All compiler builds and correctness/fault gates passed; starting bounded timing",flush=True)
        # Fixed pilot at largest count, no adaptive reductions.
        for label in sources:
            n=SIZES[-1];data=payload(n,*seeds[0]);status,out=expected(data,oracles[label])
            order=list(ARMS);rng.shuffle(order)
            for arm in order:
                ms=checked_exec(exes[label][arm],data,status,out);checks+=1
                pilot.append({"workload":label,"iterations":n,"arm":arm,"ms":ms})
                if ms>500:raise RuntimeError("Fixed pilot exceeded budget; no further timing")
        for trial,(x,y) in enumerate(seeds):
            tasks=[(label,n) for label in sources for n in SIZES]
            rng.shuffle(tasks)
            for label,n in tasks:
                data=payload(n,x,y);status,out=expected(data,oracles[label])
                order=list(ARMS)
                k=(trial+SIZES.index(n)+list(sources).index(label))%4
                order=order[k:]+order[:k]
                row={"workload":label,"iterations":n,"round":trial,"seed_x":x,"seed_y":y,"input_hex":data.hex(),"expected_hex":out.hex(),"order":order,"ms":{}}
                for arm in order:
                    row["ms"][arm]=checked_exec(exes[label][arm],data,status,out);checks+=1
                schedule.append(row)
        mem=runtime["memory_probe"](exes,oracles,seeds)
    for label in sources:
        results[label]={}
        for n in SIZES:
            rows=[r for r in schedule if r["workload"]==label and r["iterations"]==n]
            stats={arm:distribution([r["ms"][arm] for r in rows]) for arm in ARMS}
            comp={}
            for peer in ARMS[1:]:
                delta=[r["ms"][peer]-r["ms"]["runelle"] for r in rows]
                ratio=[r["ms"][peer]/r["ms"]["runelle"] for r in rows]
                comp[peer]={"median_paired_peer_over_runelle":statistics.median(ratio),"delta_ms_median":statistics.median(delta),
                            "delta_ms_min":min(delta),"delta_ms_max":max(delta),"runelle_faster_count":sum(v>0 for v in delta)}
            results[label][str(n)]={"arms":stats,"comparisons":comp}
    result={"protocol":"windows-four-language-v1","candidate_sha":actual,"harness_git":metadata(["git","rev-parse","HEAD"]),
            "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                    "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion"),"logical_cpus":os.cpu_count()},
            "toolchains":{"node":metadata(["node","--version"]),"rust":metadata(["rustc","--version","--verbose"]),
                          "msvc":metadata(["cl.exe","/Bv"]),"link":link,"kernel32":sdk,"zig":zig_meta},
            "manifest_sha256":sha256(manifest_path),"sizes":SIZES,"rounds":7,"correctness_checks":checks,
            "guards":guard_tests,"bootstrap":bootstrap,"code":code,"build_commands":commands,
            "pilot":pilot,"schedule":schedule,"results":results,"memory":mem,
            "limitations":["Three synthetic checked-int programs; not broad language or real image file processing benchmark.",
                           "Zig 0.17.1 -Osafe explicit checked overflow and Win32 bytewise I/O; C/Rust libc/std buffering differs, Runelle includes language fuel checks.",
                           "All prebuilt fresh processes after preflight, zero count startup control; includes I/O and launch.",
                           "Same hosted runner and fixed counts+seeds, no cross-host ranking. p95 seven samples is max.",
                           "Peak working set separate OS-accounted probes with independent positive control, not private allocation."]}
    args.output.write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print("FOUR_LANGUAGE_BENCHMARK_JSON_BEGIN");print(json.dumps(result));print("FOUR_LANGUAGE_BENCHMARK_JSON_END")
if __name__=="__main__":
    main()
