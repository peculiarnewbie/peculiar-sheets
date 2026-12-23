#!/usr/bin/env bash
# Builds pkg/ from IronCalc's source with the patches in patches/.
#
# Usage: ./build.sh <new folder to build in>
#
# Needs git, Python, wasm-pack, and Rust with the wasm32-unknown-unknown target.
# TEST=1 runs the engine's own tests first.
set -euo pipefail

# What @ironcalc/wasm 0.9.1 was built from.
COMMIT=eb9ca75bd99160c17902359d2d87225c4571c468

here=$(cd "$(dirname "$0")" && pwd)
work=${1:?"Usage: ./build.sh <new folder to build in>"}
if [ -e "$work" ]; then
	echo "$work already exists" >&2
	exit 1
fi

git init -q "$work"
cd "$work"
git config core.autocrlf false
git config core.longpaths true
git fetch -q --depth 1 https://github.com/ironcalc/IronCalc "$COMMIT"
git checkout -q FETCH_HEAD
git apply "$here"/patches/*.patch

if [ "${TEST:-}" = 1 ]; then cargo test -p ironcalc_base --lib; fi

# From here on, what IronCalc's own Makefile does.
export PYTHONUTF8=1
cd bindings/wasm
"$here/node_modules/.bin/tsc" types.ts --ignoreConfig --target esnext --module esnext
wasm-pack build --target web --scope ironcalc --release
python fix_types.py pkg
python third_party_notices.py --manifest-path Cargo.toml --name @ironcalc/wasm \
	--target wasm32-unknown-unknown \
	--include ../../base/THIRD-PARTY-NOTICES.md --output pkg/THIRD-PARTY-NOTICES.md

mkdir -p "$here/pkg"
cp -r pkg/{wasm.js,wasm.d.ts,wasm_bg.wasm,snippets,THIRD-PARTY-NOTICES.md} \
	../../LICENSE-MIT ../../LICENSE-Apache-2.0 "$here/pkg/"
