#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CUDA_ARCH="${CUDA_ARCH:-sm_120}"
MODE="quick"
ACTION="run"
OUT_FILE=""
REPORT_FILE=""

usage() {
  cat <<'EOF'
Usage: bash compiler/cuda-kit/home-rtx5080-all.sh [options]

Single-command turnkey qualification, competitor benchmark, and report runner
for Runelle's 7-kernel RTX 5080 suite (sm_120 Blackwell, CUDA 12.8+).

Options:
  --check             Probe node, g++, rustc, nvcc, and nvidia-smi; exit 0 on GPU-less hosts
  --host-only         Verify all 7 host oracles + CPU C++/Rust competitors (gpuVerified: false)
  --mode quick        Run quick paired benchmark (6 trials, default)
  --mode confirm      Run confirmation paired benchmark (15 trials)
  --out <json>        Write structured JSON benchmark report to <json>
  --report <md>       Write clean Markdown summary report to <md>
                      (defaults to rtx5080-report.md on CUDA GPU runs)
  -h, --help          Show this help text

Environment:
  CUDA_ARCH           Target SM architecture (default: sm_120 for RTX 5080 / CUDA 12.8+)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check)
      ACTION="check"
      shift
      ;;
    --host-only)
      ACTION="host"
      shift
      ;;
    --mode)
      if [[ $# -lt 2 ]]; then
        echo "Missing value for --mode" >&2
        exit 1
      fi
      MODE="$2"
      if [[ "$MODE" != "quick" && "$MODE" != "confirm" ]]; then
        echo "Invalid --mode '$MODE' (expected quick or confirm)" >&2
        exit 1
      fi
      shift 2
      ;;
    --out)
      if [[ $# -lt 2 ]]; then
        echo "Missing value for --out" >&2
        exit 1
      fi
      OUT_FILE="$2"
      shift 2
      ;;
    --report)
      if [[ $# -lt 2 ]]; then
        echo "Missing value for --report" >&2
        exit 1
      fi
      REPORT_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

detect_cuda() {
  local has_nvcc=0
  local has_smi=0
  local has_gpu=0
  if command -v nvcc >/dev/null 2>&1; then
    has_nvcc=1
  fi
  if command -v nvidia-smi >/dev/null 2>&1; then
    has_smi=1
    if nvidia-smi -L 2>/dev/null | grep -qE '^GPU [0-9]+:'; then
      has_gpu=1
    fi
  fi
  if [[ "$has_nvcc" -eq 1 && "$has_smi" -eq 1 && "$has_gpu" -eq 1 ]]; then
    return 0
  fi
  return 1
}

if [[ "$ACTION" == "check" ]]; then
  echo "Host toolchain:"
  command -v node >/dev/null 2>&1 && echo "  node:  $(node --version)" || echo "  node:  MISSING"
  command -v g++ >/dev/null 2>&1 && echo "  g++:   $(g++ --version | head -n 1)" || echo "  g++:   MISSING"
  command -v rustc >/dev/null 2>&1 && echo "  rustc: $(rustc --version)" || echo "  rustc: MISSING"
  if command -v nvcc >/dev/null 2>&1; then
    echo "  nvcc:  $(nvcc --version | tail -n 2 | head -n 1)"
  else
    echo "  nvcc:  MISSING"
  fi
  if command -v nvidia-smi >/dev/null 2>&1; then
    echo "  nvidia-smi: $(nvidia-smi -L 2>/dev/null || echo 'no GPUs detected')"
  else
    echo "  nvidia-smi: MISSING"
  fi
  if detect_cuda; then
    echo "READY: NVIDIA GPU and nvcc detected (target arch: ${CUDA_ARCH})"
  else
    echo "UNVERIFIED: no NVIDIA GPU / nvcc present"
  fi
  exit 0
fi

if [[ "$ACTION" == "run" ]] && ! detect_cuda; then
  echo "UNVERIFIED: no NVIDIA GPU / nvcc present" >&2
  exit 2
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/runelle-rtx5080-all-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

build_cpu_competitors() {
  COMP_ARGS=()
  if command -v g++ >/dev/null 2>&1; then
    echo "=== Building checked C++17 CPU competitor (-O3 -march=native -ffp-contract=off) ===" >&2
    g++ -std=c++17 -O3 -march=native -ffp-contract=off -Wall -Wextra -Werror \
      "${SCRIPT_DIR}/competitors_cpu.cpp" -o "${TMP_DIR}/competitors_cpu_cpp"
    COMP_ARGS+=(--cpp-bin "${TMP_DIR}/competitors_cpu_cpp")
  fi
  if command -v rustc >/dev/null 2>&1; then
    echo "=== Building checked Rust CPU competitor (-C opt-level=3 -C overflow-checks=on) ===" >&2
    rustc -C opt-level=3 -C overflow-checks=on -D warnings \
      "${SCRIPT_DIR}/competitors_cpu.rs" -o "${TMP_DIR}/competitors_cpu_rs"
    COMP_ARGS+=(--rust-bin "${TMP_DIR}/competitors_cpu_rs")
  fi
}

if [[ "$ACTION" == "host" ]]; then
  echo "HOST-ONLY / GPU UNVERIFIED: verifying all 7 host oracles + CPU C++/Rust competitors..." >&2
  g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST \
    -x c++ "${SCRIPT_DIR}/kit_verify.cu" -x none -o "${TMP_DIR}/kit_verify_host"
  "${TMP_DIR}/kit_verify_host" >&2

  g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST \
    -x c++ "${SCRIPT_DIR}/kit_bench.cu" -x none -o "${TMP_DIR}/kit_bench_host"

  build_cpu_competitors

  BENCH_ARGS=(
    --host-only
    --mode "$MODE"
    --bin "${TMP_DIR}/kit_bench_host"
    --replay-check
    "${COMP_ARGS[@]}"
  )
  if [[ -n "$OUT_FILE" ]]; then
    BENCH_ARGS+=(--out "$OUT_FILE")
  fi
  if [[ -n "$REPORT_FILE" ]]; then
    BENCH_ARGS+=(--report "$REPORT_FILE")
  fi
  node "${SCRIPT_DIR}/bench-rtx5080.js" "${BENCH_ARGS[@]}"
  exit 0
fi

echo "=== RTX 5080 / CUDA Environment ===" >&2
nvidia-smi --query-gpu=name,driver_version,memory.total,compute_cap --format=csv >&2
nvcc --version >&2

NVCC_RELEASE="$(nvcc --version | sed -nE 's/.*release ([0-9]+\.[0-9]+).*/\1/p' | head -n 1)"
echo "Detected CUDA release: ${NVCC_RELEASE:-unknown}, target arch: ${CUDA_ARCH}" >&2
if [[ "$CUDA_ARCH" == "sm_120" && -n "$NVCC_RELEASE" ]]; then
  MAJOR="${NVCC_RELEASE%%.*}"
  MINOR="${NVCC_RELEASE#*.}"
  if [[ "$MAJOR" -lt 12 || ( "$MAJOR" -eq 12 && "$MINOR" -lt 8 ) ]]; then
    echo "ERROR: sm_120 (Blackwell RTX 5080) requires CUDA 12.8+ (found ${NVCC_RELEASE})" >&2
    exit 1
  fi
fi

# Mandatory strict IEEE binary32 non-fused flags + PTXAS resource report.
NVCC_FLAGS=(
  -std=c++17
  -O3
  -arch="${CUDA_ARCH}"
  --fmad=false
  --ftz=false
  --prec-div=true
  --prec-sqrt=true
  --ptxas-options=-v
)

PTXAS_LOG="${TMP_DIR}/ptxas_all.log"

echo "=== Compiling kit_verify.cu (${CUDA_ARCH}) ===" >&2
nvcc "${NVCC_FLAGS[@]}" "${SCRIPT_DIR}/kit_verify.cu" -o "${TMP_DIR}/kit_verify_cuda" \
  2>&1 | tee "${TMP_DIR}/ptxas_verify.log" >&2

echo "=== Running CUDA Qualification & Fault-Injection Suite (all 7 kernels) ===" >&2
"${TMP_DIR}/kit_verify_cuda" >&2

echo "=== Compiling kit_bench.cu (${CUDA_ARCH}) ===" >&2
nvcc "${NVCC_FLAGS[@]}" "${SCRIPT_DIR}/kit_bench.cu" -o "${TMP_DIR}/kit_bench_cuda" \
  2>&1 | tee "${TMP_DIR}/ptxas_bench.log" >&2

cat "${TMP_DIR}/ptxas_verify.log" "${TMP_DIR}/ptxas_bench.log" > "${PTXAS_LOG}"

build_cpu_competitors

if [[ -z "$REPORT_FILE" ]]; then
  REPORT_FILE="rtx5080-report.md"
fi

echo "=== Running Paired Benchmark (mode=${MODE}, checked + unchecked CUDA + CPU competitors) ===" >&2
BENCH_ARGS=(
  --mode "$MODE"
  --include-unchecked
  --replay-check
  --bin "${TMP_DIR}/kit_bench_cuda"
  --ptxas-log "${PTXAS_LOG}"
  --report "$REPORT_FILE"
  "${COMP_ARGS[@]}"
)
if [[ -n "$OUT_FILE" ]]; then
  BENCH_ARGS+=(--out "$OUT_FILE")
fi
node "${SCRIPT_DIR}/bench-rtx5080.js" "${BENCH_ARGS[@]}"

echo "=== Verifying frozen single-op emitters on CUDA (compiler/cuda-add untouched) ===" >&2
node "${REPO_ROOT}/compiler/cuda-add" --emit-cuda --allow-cuda-source < "${REPO_ROOT}/compiler/cuda-add/example.json" > "${TMP_DIR}/add.cu"
nvcc -std=c++17 -O3 -arch="${CUDA_ARCH}" "${TMP_DIR}/add.cu" -o "${TMP_DIR}/verify_add"
"${TMP_DIR}/verify_add" >&2

node "${REPO_ROOT}/compiler/cuda-row-sum" --emit-cuda --allow-cuda-source < "${REPO_ROOT}/compiler/cuda-row-sum/example.tensor" > "${TMP_DIR}/row_sum.cu"
nvcc -std=c++17 -O3 -arch="${CUDA_ARCH}" "${TMP_DIR}/row_sum.cu" -o "${TMP_DIR}/verify_row_sum"
"${TMP_DIR}/verify_row_sum" >&2

echo "RTX 5080 unified suite completed on ${CUDA_ARCH}. Report: ${REPORT_FILE}" >&2
