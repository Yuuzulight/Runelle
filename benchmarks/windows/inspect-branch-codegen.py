"""Read-only codegen evidence: exact #75 / C / Rust branch fixture, no timed trials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import struct
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
p=runpy.run_path(str(HERE/"bench-fused-branches.py"))
build_toolchain,discover_msvc,child=p["build_toolchain"],p["discover_msvc"],p["child"]
sha256,metadata=p["sha256"],p["metadata"]
payload,expected=p["payload"],p["expected"]
oracle=p["p"]["branch_oracle"]
describe,compile_fixture=p["describe"],p["compile_fixture"]
CANDIDATE="f9b74372be321e7c8bad0de6ace0bd01acd2e218"
SOURCE_SHA="b358477c643cde24c7ce2c0b13f57db6a55ca235c17f9e1b035d038bdb4ccc21"
BLOB_SHA="544e3914cde00157d7d3bcc3f256c18bff7c10a9390e228eaeb75eada448e570"
C_SHA="d36c9346f0380a552ee23cf84d7d04c4c9cf56ee7cbcba74b33f90263e30e186"
RUST_SHA="216c0c2a7131315fe96aa973b50ede17ce9fcd25b015c3287728da1533fbe871"

def check(exe, data, status, out):
    r=subprocess.run([str(exe)],input=data,capture_output=True,cwd=exe.parent,timeout=3)
    if r.returncode!=status or r.stdout!=out:
        raise AssertionError(f"{exe.name}: input {data.hex()} expected {status}/{out.hex()} actual {r.returncode}/{r.stdout.hex()}")

def dump(path, dest):
    cmd=["dumpbin.exe","/NOLOGO","/DISASM:BYTES",str(path)]
    r=subprocess.run(cmd,capture_output=True,cwd=path.parent,timeout=20)
    if r.returncode or not r.stdout:
        raise RuntimeError(f"dumpbin failed {r.returncode}: {r.stderr!r}")
    text=r.stdout.decode("utf-8",errors="replace")
    dest.write_text(text,encoding="utf-8")
    return text

def pe_locate_blob(exe, blob):
    b=exe.read_bytes()
    if b[:2]!=b"MZ":
        raise AssertionError("Expected MZ")
    pe=struct.unpack_from("<I",b,0x3c)[0]
    if b[pe:pe+4]!=b"PE\x00\x00" or struct.unpack_from("<H",b,pe+4)[0]!=0x8664:
        raise AssertionError("Expected AMD64 PE")
    count=struct.unpack_from("<H",b,pe+6)[0]
    opt=pe+24
    if struct.unpack_from("<H",b,opt)[0]!=0x20b:
        raise AssertionError("Expected PE32+")
    base=struct.unpack_from("<Q",b,opt+24)[0]
    table=opt+struct.unpack_from("<H",b,pe+20)[0]
    matches=[]
    for k in range(count):
        off=table+40*k
        name=b[off:off+8].rstrip(b"\x00")
        va,rawsize,rawptr=struct.unpack_from("<III",b,off+12)
        if name!=b".text":
            continue
        section=b[rawptr:rawptr+rawsize]
        at=section.find(blob)
        if at>=0 and section.find(blob,at+1)<0:
            matches.append({"file_offset":rawptr+at,"rva":va+at,"image_base":base,"virtual_address":base+va+at})
    if len(matches)!=1:
        raise AssertionError("Expected unique verbatim raw blob in PE .text")
    return matches[0]

# Preserve dumpbin lines with addresses, raw instruction bytes, mnemonics.
LINE=re.compile(r"^\s*([0-9A-Fa-f]{8,16}):\s+(.+)$",re.MULTILINE)
def rows(text):
    return [(int(m.group(1),16),m.group(0)) for m in LINE.finditer(text)]

def excerpt_by_constants(text):
    # Match source LCG multiplier/addend in disassembled operands OR raw imm32
    # bytes. Capture broad context for manual loop-edge and branch validation.
    lines=text.splitlines()
    matches=[]
    for i,l in enumerate(lines):
        if re.search(r"(?i)\b(?:0*6255h|0x6255|25173|0*3619h|0x3619|13849)\b|\b55 62 00 00\b|\b19 36 00 00\b",l):
            matches.append(i)
    selected=set()
    for i in matches:
        selected.update(range(max(i-18,0),min(i+37,len(lines))))
    return {"matched_lines":len(matches),"text":"\n".join(lines[i] for i in sorted(selected)),"line_indices":sorted(selected)}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--candidate-root",required=True,type=Path)
    parser.add_argument("--output-directory",required=True,type=Path)
    args=parser.parse_args()
    root=args.candidate_root.resolve(strict=True)
    actual=subprocess.check_output(["git","-C",str(root),"rev-parse","HEAD"],text=True).strip()
    if actual!=CANDIDATE:
        raise RuntimeError("Unexpected checkout")
    out=args.output_directory.resolve()
    out.mkdir(parents=True,exist_ok=True)
    src,c,rust=(HERE/"runtime-branch.runelle",HERE/"runtime-branch.c",HERE/"runtime-branch.rs")
    for path,digest in [(src,SOURCE_SHA),(c,C_SHA),(rust,RUST_SHA)]:
        if sha256(path)!=digest:
            raise AssertionError("Changed fixture source")
    manifest=json.loads((HERE/"paired-fixed-inputs.json").read_text(encoding="utf-8"))
    link,sdk=discover_msvc()
    checks=0
    with tempfile.TemporaryDirectory(prefix="runelle-disassembly-") as tmp:
        work=Path(tmp)
        (work/"bootstrap").mkdir()
        exe,bootstrap=build_toolchain(work/"bootstrap",link,sdk,source_root=root,source=src)
        if not bootstrap["stage2_stage3_pe_equal"] or bootstrap["fixture_blob_sha256"]!=BLOB_SHA:
            raise AssertionError("Unexpected #75 blob or bootstrap PE parity failure")
        blob=(work/"bootstrap"/"fixture.bin").read_bytes()
        code=describe(exe,blob,src.read_bytes(),True)
        # Confirm packaged PE is byte-identical to established #75 fixture.
        if code["pe_sha256"]!="60585a7df1aff99b8948132e5ab16411a4c20b53a8bbfda1b441020dea200bf8":
            raise AssertionError("Unexpected packaged PE")
        loc=pe_locate_blob(exe,blob)
        cexe,rexe,cobj=work/"c.exe",work/"rust.exe",work/"c.obj"
        cc=["cl.exe","/nologo","/O2","/W4","/WX","/TC",str(c),"/Fo"+str(cobj),"/Fe"+str(cexe)]
        rc=["rustc","--edition=2021","-Copt-level=3","-Coverflow-checks=yes",str(rust),"-o",str(rexe)]
        child(cc,cwd=work);child(rc,cwd=work)
        for case in manifest["preflight_cases"]:
            data=bytes.fromhex(case["input_hex"])
            status,output=expected(data,oracle)
            if case["status"]!=status:
                raise AssertionError("Unexpected oracle status")
            for arm in (exe,cexe,rexe):
                check(arm,data,status,output);checks+=1
        for data in (payload(10_000_000,65535,1),payload(3568000,49321,55555)):
            status,output=expected(data,oracle)
            for arm in (exe,cexe,rexe):
                check(arm,data,status,output);checks+=1
        guard_src=src.read_bytes().replace(b"limit 10000000",b"limit 1",1)
        ge,gb=compile_fixture(work,guard_src,"fuel",root,link,sdk)
        gd=describe(ge,gb,guard_src,True,limit=1)
        for n,status in [(1,0),(2,6)]:
            data=payload(n,123,456);out_bytes=oracle(n,123,456) if status==0 else b""
            check(ge,data,status,out_bytes);checks+=1
        # Untimed overflow prefix control: selected path must still abort.
        point=b"  while n {\n"
        assert src.read_bytes().count(point)==1
        overflow_src=src.read_bytes().replace(point,point+b"    write(42)\n    set x=add(2147483647,n)\n",1)
        oe,ob=compile_fixture(work,overflow_src,"overflow",root,link,sdk)
        od=describe(oe,ob,overflow_src,True)
        for n,status,out_bytes in [(0,0,oracle(0,123,456)),(1,3,b"*")]:
            check(oe,payload(n,123,456),status,out_bytes);checks+=1
        # Save exact fixture artifacts and dump them as compiled: no alternate
        # codegen flags, no assembly-only rebuild, no executable instrumentation.
        artifact_files={"runelle.bin":work/"bootstrap"/"fixture.bin","runelle.exe":exe,"c.obj":cobj,"c.exe":cexe,"rust.exe":rexe}
        for name,path in artifact_files.items():shutil.copy2(path,out/name)
        dumps={name:dump(path,out/(name+".disasm.txt")) for name,path in artifact_files.items() if name!="runelle.bin"}
        # Known raw loop spans the while-test JZ and branch threshold group.
        group=next(g for g in code["static_decode"]["fused_compare_groups"] if g["offset"]==472)
        assert group["target"]==505
        addresses=rows(dumps["runelle.exe"])
        # Broad loop window includes loop setup, threshold and final backedge.
        start=loc["virtual_address"]+390
        end=loc["virtual_address"]+557
        runelle_text="\n".join(l for addr,l in addresses if start<=addr<end)
        if not any(addr==loc["virtual_address"]+472 for addr,_ in addresses):
            raise AssertionError("Dumpbin instruction mapping didn't match raw loop")
        extracts={"runelle":{"text":runelle_text,"raw_window":(390,557),"blob_location":loc},
                  "c.obj":excerpt_by_constants(dumps["c.obj"]),
                  "c.exe":excerpt_by_constants(dumps["c.exe"]),
                  "rust.exe":excerpt_by_constants(dumps["rust.exe"])}
        # If constants aren't available, retain complete dumps for manual review
        # without silently asserting we identified a hot loop.
        for name,item in extracts.items():
            (out/(name+".loop.txt")).write_text(item["text"]+"\n",encoding="utf-8")
            print("DISASM_EXTRACT_BEGIN",name,flush=True)
            print(item["text"][:18000],flush=True)
            print("DISASM_EXTRACT_END",name,flush=True)
        # Build helper records elapsed setup time; discard it rather than
        # making incidental timing claims from the disassembly-only run.
        bootstrap.pop("bootstrap_plus_fixture_build_ms",None)
        result={"protocol":"windows-disassembly-only-v1","candidate_sha":actual,
                "harness_git":metadata(["git","rev-parse","HEAD"]),"correctness_checks":checks,
                "host":{"cpu":metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"]),
                        "image":os.environ.get("ImageOS"),"image_version":os.environ.get("ImageVersion")},
                "toolchains":{"node":metadata(["node","--version"]),"rust":metadata(["rustc","--version","--verbose"]),
                              "msvc":metadata(["cl.exe","/Bv"]),"dumpbin":metadata(["dumpbin.exe","/?"]).splitlines()[:5],
                              "link":link,"kernel32":sdk},"build_commands":{"c":cc,"rust":rc},
                "sources":{str(s.name):sha256(s) for s in (src,c,rust)},"bootstrap":bootstrap,"runelle":code,
                "file_hashes":{name:sha256(path) for name,path in artifact_files.items()},
                "guard_blobs":{"fuel":gd["raw_sha256"],"overflow":od["raw_sha256"]},
                "extracts":{label:{k:v for k,v in item.items() if k!="text"} for label,item in extracts.items()},
                "limitations":["No execution timing, no hardware performance counters.",
                               "Extracts by constants need manual loop-edge verification; static opcodes do not imply branch-miss rates."]}
        (out/"evidence.json").write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
        print("DISASM_EVIDENCE_JSON_BEGIN");print(json.dumps(result));print("DISASM_EVIDENCE_JSON_END")
if __name__=="__main__":
    main()
