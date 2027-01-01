#!/usr/bin/env bash
set -euo pipefail

# One-command RTX 5080 (sm_120 CUDA + Vulkan SPIR-V 1.0) ecosystem qualification launcher.
# Runs Runelle's 14-kernel PTX suite, Aether gpu_kernels.runelle, Sylphira gpu_mtoon.runelle,
# Vulkan SPIR-V 1.0 validation (spirv-val when installed), verify_ptx_driver.cu host oracles,
# and live CUDA dispatch when an NVIDIA GPU + CUDA Toolkit are available.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${SCRIPT_DIR}/rtx5080-ecosystem-qualify.js" "$@"
