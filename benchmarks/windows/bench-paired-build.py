"""Compile two pinned bootstrap revisions once, then replay fixed inputs."""
import argparse
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
protocol = runpy.run_path(str(HERE / "bench-runtime.py"))
build_toolchain = protocol["build_toolchain"]
discover_msvc = protocol["discover_msvc"]
child = protocol["child"]
metadata = protocol["metadata"]

def verify_checkout(root, expected):
    actual = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
    if actual != expected:
        raise RuntimeError(f"Checkout {actual} != expected {expected}")
    return actual

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--baseline-root", required=True, type=Path)
    p.add_argument("--candidate-root", required=True, type=Path)
    p.add_argument("--baseline-sha", required=True)
    p.add_argument("--candidate-sha", required=True)
    p.add_argument("--manifest", type=Path, default=HERE / "paired-fixed-inputs.json")
    p.add_argument("--output-directory", required=True, type=Path)
    args = p.parse_args()
    roots = {"baseline": args.baseline_root.resolve(strict=True), "candidate": args.candidate_root.resolve(strict=True)}
    refs = {"baseline": args.baseline_sha, "candidate": args.candidate_sha}
    if refs["baseline"] == refs["candidate"]:
        raise ValueError("Distinct exact commit SHAs required")
    for arm in roots:
        verify_checkout(roots[arm], refs[arm])
    out = args.output_directory.resolve()
    out.mkdir(parents=True, exist_ok=True)
    link, sdk = discover_msvc()
    fixture = HERE / "runtime-loop.runelle"
    provenance = {"refs": refs,
                  "toolchains": {"node": metadata(["node", "--version"]), "msvc": metadata(["cl.exe", "/Bv"]), "link": link, "kernel32": sdk},
                  "host": metadata(["powershell.exe","-NoProfile","-Command","(Get-CimInstance Win32_Processor).Name"])}
    with tempfile.TemporaryDirectory(prefix="runelle-paired-build-") as tmp:
        work = Path(tmp)
        exes = {}
        for arm, root in roots.items():
            d = work / arm
            d.mkdir()
            exe, details = build_toolchain(d, link, sdk, source_root=root, source=fixture)
            exes[arm] = exe
            provenance[arm] = details
            print(arm, refs[arm], "raw bytes", details["fixture_blob_bytes"],
                  "PE bytes", details["fixture_pe_bytes"], flush=True)
        (out / "pair-build-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
        _, stdout = child([sys.executable, str(HERE / "bench-paired.py"),
                           "--manifest", str(args.manifest.resolve()),
                           "--baseline", str(exes["baseline"]), "--candidate", str(exes["candidate"]),
                           "--output", str(out / "paired-results.json")], cwd=work)
        print(stdout.decode("utf-8"), end="")
    data = json.loads((out / "paired-results.json").read_text(encoding="utf-8"))
    summary = ["# Fixed-input paired Windows compiler comparison", "",
               f"Baseline: {refs['baseline']}; candidate: {refs['candidate']}",
               f"Correctness checks: {data['correctness_checks']}/{data['correctness_checks']}",
               "", "| Iterations | Baseline median / p95 ms | Candidate median / p95 ms | Paired median speedup |",
               "|---:|---:|---:|---:|"]
    for n, row in data["results"].items():
        b, c = row["baseline"], row["candidate"]
        summary.append(f"| {int(n):,} | {b['median_ms']:.3f} / {b['p95_ms']:.3f} | "
                       f"{c['median_ms']:.3f} / {c['p95_ms']:.3f} | {row['median_paired_speedup']:.3f}x |")
    summary.extend(["", "Same host, fixed counts and seeds, prebuilt binaries. Times include process launch and I/O. No isolated kernel or memory claim.",
                    f"Raw fixture bytes: {provenance['baseline']['fixture_blob_bytes']} -> {provenance['candidate']['fixture_blob_bytes']}; "
                    f"PE bytes: {provenance['baseline']['fixture_pe_bytes']} -> {provenance['candidate']['fixture_pe_bytes']}."])
    report = "\n".join(summary) + "\n"
    print(report)
    print("PAIRED_BENCHMARK_JSON_BEGIN")
    print(json.dumps({"provenance": provenance, "paired": data}))
    print("PAIRED_BENCHMARK_JSON_END")
    import os
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(report)

if __name__ == "__main__":
    main()
