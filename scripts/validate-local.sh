#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ ! -e .rendrix-benchmark.lock ]] || { echo "A benchmark is running." >&2; exit 1; }
bun install --frozen-lockfile
cargo fmt --check
cargo check --locked
cpu_tree=$(cargo tree --locked --prefix none --edges normal)
if grep -Eq '^(wgpu|ash |vello_gpu|vello )' <<< "$cpu_tree"; then
  echo "CPU graph unexpectedly contains a GPU API." >&2
  exit 1
fi
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --release --locked
export RENDRIX_ENGINE="$(realpath "${CARGO_TARGET_DIR:-target}/release/rendrix-engine")"
bun run typecheck
VK_DRIVER_FILES=/nonexistent/no-gpu.json bun test tests
bun scripts/validate-acceptance.ts
cargo check --locked --features gpu --all-targets
cargo clippy --locked --features gpu --all-targets -- -D warnings
cargo test --locked --features gpu
if [[ ${RENDRIX_HARDWARE_GPU:-0} == 1 ]]; then
  cargo test --locked --features gpu gpu_padded_readback -- --ignored
fi
cargo build --locked --features gpu
export RENDRIX_GPU_ENGINE="$(realpath "${CARGO_TARGET_DIR:-target}/debug/rendrix-engine")"
bun test tests/backend-policy.test.ts
if [[ ${RENDRIX_HARDWARE_GPU:-0} == 1 ]]; then
  bun test tests/gpu.test.ts --test-name-pattern 'hardware GPU'
fi
