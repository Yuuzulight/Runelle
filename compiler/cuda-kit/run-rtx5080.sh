#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CUDA_ARCH="${CUDA_ARCH:-sm_120}"
MODE="quick"
ACTION="run"
OUT_FILE=""

usage() {
  cat <<'EOF'
Usage: bash compiler/cuda-kit/run-rtx5080.sh [options]

Options:
  --check           Probe nvcc, nvidia-smi, g++, and node; exit cleanly on GPU-less hosts
  --host-only       Build and run CPU C++ oracle verification + host-only benchmark dry run
  --mode quick      Run CUDA qualification + paired benchmark (6 trials, default)
  --mode confirm    Run CUDA qualification + paired benchmark (15 trials)
  --out <path>      Save JSON benchmark report to <path>
  -h, --help        Show this help text

Environment:
  CUDA_ARCH         Target SM architecture (default: sm_120 for RTX 5080 Blackwell / CUDA 12.8+)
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
  command -v node >/dev/null 2>&1 && echo "  node: $(node --version)" || echo "  node: MISSING"
  command -v g++ >/dev/null 2>&1 && echo "  g++:  $(g++ --version | head -n 1)" || echo "  g++:  MISSING"
  if command -v nvcc >/dev/null 2>&1; then
    echo "  nvcc: $(nvcc --version | tail -n 2 | head -n 1)"
  else
    echo "  nvcc: MISSING"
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

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/runelle-cuda-kit-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

if [[ "$ACTION" == "host" ]]; then
  echo "HOST-ONLY / GPU UNVERIFIED: compiling and running C++17 CPU oracle suite..."
  g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST \
    -x c++ "${SCRIPT_DIR}/kit_verify.cu" -x none -o "${TMP_DIR}/kit_verify_host"
  "${TMP_DIR}/kit_verify_host"
  EXTRA_ARGS=()
  if [[ -n "$OUT_FILE" ]]; then
    EXTRA_ARGS+=(--out "$OUT_FILE")
  fi
  node "${SCRIPT_DIR}/bench-rtx5080.js" --host-only --mode "$MODE" --replay-check "${EXTRA_ARGS[@]}"
  exit 0
fi

if ! detect_cuda; then
  echo "UNVERIFIED: no NVIDIA GPU / nvcc present" >&2
  exit 2
fi

echo "=== RTX 5080 / CUDA Environment ==="
nvidia-smi --query-gpu=name,driver_version,memory.total,compute_cap --format=csv
nvcc --version

NVCC_RELEASE="$(nvcc --version | sed -nE 's/.*release ([0-9]+\.[0-9]+).*/\1/p' | head -n 1)"
echo "Detected CUDA release: ${NVCC_RELEASE:-unknown}, target arch: ${CUDA_ARCH}"
if [[ "$CUDA_ARCH" == "sm_120" && -n "$NVCC_RELEASE" ]]; then
  MAJOR="${NVCC_RELEASE%%.*}"
  MINOR="${NVCC_RELEASE#*.}"
  if [[ "$MAJOR" -lt 12 || ( "$MAJOR" -eq 12 && "$MINOR" -lt 8 ) ]]; then
    echo "ERROR: sm_120 (Blackwell RTX 5080) requires CUDA 12.8+ (found ${NVCC_RELEASE})" >&2
    exit 1
  fi
fi

# Strict IEEE non-fused binary32 flags: no FMA contraction, no flush-to-zero.
NVCC_FLAGS=(
  -std=c++17
  -O3
  -arch="${CUDA_ARCH}"
  --ptxas-options=-v
  --fmad=false
  --ftz=false
  --prec-div=true
  --prec-sqrt=true
)

echo "=== Compiling kit_verify.cu (${CUDA_ARCH}) ==="
nvcc "${NVCC_FLAGS[@]}" "${SCRIPT_DIR}/kit_verify.cu" -o "${TMP_DIR}/kit_verify_cuda"

echo "=== Running CUDA Qualification & Fault-Injection Suite ==="
"${TMP_DIR}/kit_verify_cuda"

echo "=== Compiling kit_bench.cu (${CUDA_ARCH}) ==="
nvcc "${NVCC_FLAGS[@]}" "${SCRIPT_DIR}/kit_bench.cu" -o "${TMP_DIR}/kit_bench_cuda"

echo "=== Running Paired Benchmark (mode=${MODE}) ==="
EXTRA_ARGS=()
if [[ -n "$OUT_FILE" ]]; then
  EXTRA_ARGS+=(--out "$OUT_FILE")
fi
node "${SCRIPT_DIR}/bench-rtx5080.js" --mode "$MODE" --bin "${TMP_DIR}/kit_bench_cuda" --replay-check "${EXTRA_ARGS[@]}"

echo "=== Also verifying frozen single-op emitters on CUDA ==="
node "${REPO_ROOT}/compiler/cuda-add" --emit-cuda --allow-cuda-source < "${REPO_ROOT}/compiler/cuda-add/example.json" > "${TMP_DIR}/add.cu"
nvcc -std=c++17 -O3 -arch="${CUDA_ARCH}" "${TMP_DIR}/add.cu" -o "${TMP_DIR}/verify_add"
"${TMP_DIR}/verify_add"

node "${REPO_ROOT}/compiler/cuda-row-sum" --emit-cuda --allow-cuda-source < "${REPO_ROOT}/compiler/cuda-row-sum/example.tensor" > "${TMP_DIR}/row_sum.cu"
nvcc -std=c++17 -O3 -arch="${CUDA_ARCH}" "${TMP_DIR}/row_sum.cu" -o "${TMP_DIR}/verify_row_sum"
"${TMP_DIR}/verify_row_sum"

echo "CUDA kit verification completed on ${CUDA_ARCH}."
