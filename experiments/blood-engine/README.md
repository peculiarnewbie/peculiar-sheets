# Blood Unified Spreadsheet Engine Experiment

Prototype unified headless spreadsheet **core engine** and **formula engine** written in **Blood (`v0.0.28`)**, designed to eliminate the duplicated grid state and full-matrix serialization between host, `SheetStore`, `WorkbookCoordinator`, and HyperFormula/IronCalc in `peculiar-sheets`, while targeting both web (`peculiar-sheets`) and a native desktop frontend.

## Workspace Layout

- `workspace.blood` — Blood workspace grouping 3 members:
  - `engine/` (`caps: []`, zero FFI, zero `unsafe`) — Pure headless spreadsheet engine:
    - `src/types.blood` — `SheetId`, `RowId`, `CellAddr`, `StableCellKey`, `CellValue`, `RawCell`, `CellInput`, `ChangeSet`, `ViewportSlice`, `Command`
    - `src/metrics.blood` — Sparse `RowMetrics` (`O(1)` uniform, `O(log overrides)` binary search with prefix deltas, mirroring `packages/spreadsheets/src/grid/rowMetrics.ts`)
    - `src/storage.blood` — `Sheet` with row slots that keep their place when rows are inserted, deleted or reordered, and `O(1)` `RowId <-> physical row` map
    - `src/col_store.blood` — Cells by column in chunks of 1,024 row slots (`Empty` / `StrIds` / `Tagged` / `Sparse`), formula results included; inserting and deleting columns moves no cells
    - `src/string_pool.blood` — Append-only pool of all cell texts in 256 KB segments (`StrId`), compacted when most of it is dead. Undo history has its own texts, so it can move between workbooks
    - `src/formula_tiles.blood` — Which cells have a formula, and its template, in tiles of 256 row slots per column (`Empty` / `Uniform` / `Sparse` / `Dense`)
    - `src/ast.blood` — Arena-indexed `ExprArena` AST, A1 conversion, canonical AST-to-string formatter, AST structural reference shifting (`insert`, `delete`, `reorder`, `copy_delta`), and dependency extraction
    - `src/parser.blood` — Formula lexer + recursive-descent parser (cell/range refs, `$` absolute refs, cross-sheet refs including `'Quoted Sheet'!A1:B5`, operators, precedence, function calls, error literals)
    - `src/depgraph.blood` — Two-tier dependency DAG (O(1) point deps + per-sheet bounding-box range deps so `=SUM(A1:A50000)` is 1 edge, not 50,000), sheet-level referencer index, Kahn's topological sort, and cycle detection (`#CYCLE!`)
    - `src/history.blood` — Unified workbook+sheet transactional undo/redo log with compact inverse entries (`CellBatch`, `InsertRows`, `DeleteRows`, `ReorderRows`, `RowHeight`, `ColWidth`) and per-formula AST patches
    - `src/workbook.blood` — Unified `Workbook`, streaming range evaluator, batch command ingress (`workbook_apply_batch` with compound batch undo), viewport-slice reads (`workbook_read_viewport`), row/column insert & delete, sheet rename/delete, autofill formula shifting, and incremental topological recalculation
    - `src/criteria.blood`, `src/functions.blood`, `src/functions_tests.blood` — 50 additional Tier-1 Excel functions (64 total: `IFERROR`/`IFNA`/`IFS`/`XOR`, `SUMIF(S)`/`COUNTIF(S)`/`AVERAGEIF(S)` with wildcards, `INDEX`/`MATCH`/`VLOOKUP`/`HLOOKUP`/`XLOOKUP`, `SUMPRODUCT`, math, UTF-8 text, and type/info functions)
    - `src/workbook_tests.blood`, `src/structural_tests.blood`, `src/fuzz_tests.blood` — Unit, structural, and `std.Tape` property-based fuzz tests (78 Blood tests total, 50–150 seeds verified per property)
  - `ffi/` — Zero-`unsafe` C-ABI & WebAssembly boundary:
    - `src/cabi.blood` — Opaque `u64` handle exports via `std.hot.try_box_new` / `try_with_box_mut`
    - `src/binary_abi.blood` & `src/binary_abi_tests.blood` — ABI v2 little-endian binary batch command ingress (`ps_apply_batch_bin`, opcodes 1–13 incl. `InsertCols`, `DeleteCols`, `RenameSheet`), binary viewport slice read (`ps_read_viewport_bin`), binary `ChangeSet` undo/redo (`ps_undo_bin`, `ps_redo_bin`), `ps_delete_sheet_bin`, `ps_shift_formula_delta`, and sheet lookup (`ps_find_sheet_id`, `ps_find_sheet_name`)
  - `ts/` — TypeScript WASM client & `peculiar-sheets` adapter spike:
    - `binary-protocol.ts` — Pure zero-dependency LE binary encoder/decoder (`encodeBatchCommands`, `decodeChangeSet`, `decodeViewportSlice`)
    - `blood-wasm-client.ts` — `createBloodEngineWasm` client with scratch buffer growth, memory-growth-safe views, and `ChangeSet` subscriptions
    - `peculiar-adapter.ts` — Drop-in `createBloodFormulaEngine` (`FormulaEngine` contract) + SolidJS 2 `createBloodViewportBridge` (fine-grained per-`RowId` reactive signals, zero `SheetStore` matrix duplication)
    - `blood-wasm.test.ts` — 43 Bun tests (243 assertions) covering binary codec, v2 WASM client, Tier-1 functions, whole-axis ranges, column/sheet/autofill ops, `FormulaEngine` conformance, and SolidJS reactive viewport bridge
  - `bench/` — 50,000-row release benchmark (`src/main.blood`)
- `probe-native-ffi.ts` — Live TypeScript/Bun (`bun:ffi`) integration test calling `out/ps_engine.dll`

## Running Tests, Interop Probe, and Benchmark

```powershell
$blood = "$env:LOCALAPPDATA\Programs\Blood\bin\blood.exe"

# Check, lint, and run all 12 unit/integration tests
& $blood check
& $blood lint
& $blood test

# Build native Windows DLL + auto-generated C11 header (out/ps_engine.h)
& $blood build ffi --emit cdylib --emit-header out/ps_engine.h -o out/ps_engine.dll

# Run live TypeScript/Bun FFI integration probe against ps_engine.dll
bun run probe-native-ffi.ts

# Build and run the 50,000-row release benchmark
& $blood build bench.main -o out/ps_bench.exe
.\out\ps_bench.exe

# Run the head-to-head Bun 1.4.4 comparison against peculiar-sheets Core, HyperFormula 3.5, and IronCalc WASM 0.9
cd ..\..
bun run --conditions=browser experiments/blood-engine/compare-bun.ts
```

### Building the Apps on Linux

`scripts/build-linux.sh` builds `ps_server`, `ps_cli` and `ps_desktop` with Blood v0.0.28. The desktop app needs a Vulkan driver, [wgpu-native v29](https://github.com/gfx-rs/wgpu-native/releases) unpacked in `~/.local/wgpu-native` (or `$WGPU_NATIVE`), and the development packages for Wayland, XCB, xkbcommon, FreeType, HarfBuzz and Fontconfig. When it runs, it uses `zenity` for file dialogs and `xdg-open` for links. Most icons are vectors that the app draws itself, so they need no icon font. Install Noto Sans for numbers and italics, and DejaVu Sans for the few symbols that are still text, such as check marks.

## Head-to-Head Comparison in Bun 1.4.4 (50,000 Rows)

Exact same dataset (50,000 rows × 4 `i64`/`i32` ints + 200 sparse row-height overrides + 1,000 row formulas `=A{r}+B{r}*2` + 5 cross-sheet range formulas `SUM`/`AVERAGE`/`MIN`/`MAX` over `A1:A50000` and `SUM` over `E1:E1000`) measured on the same machine in Bun `1.4.4`:

| Operation | `peculiar-sheets` Core only (TS) | `+ HyperFormula 3.5` | `+ IronCalc WASM 0.9` | Blood via `bun:ffi` (DLL) | Blood Native (`ps_bench.exe`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bulk load 50k × 4 | 8.06 ms | 723.76 ms | 788.49 ms | **1.84 ms** | **0.34 ms** |
| `RowId` lookup (per op) | 47.69 µs | 50.48 µs | 46.27 µs | **0.20 µs** | **0.02 µs** |
| Setup 1k row + 5×50k formulas | 1.70 ms *(strings)* | 125.78 ms | 85.35 ms | **6.71 ms** | **4.14 ms** |
| Incr. edit (1 row + 1k `SUM`) | 1.03 µs *(no eval)* | 162.47 µs | 79.06 ms | **28.78 µs** | **27.33 µs** |
| Incr. edit (4× 50k ranges) | N/A | 17.97 ms | 78.08 ms | **0.71 ms** | **0.74 ms** |
| Viewport read (50×5 slice) | **6.22 µs** | 8.39 µs | 14.16 µs | 32.42 µs *(JSON)* | **7.20 µs** |
| `insertRows(at=500, n=1)` | 5.31 ms | 48.19 ms | 551.34 ms | **4.46 ms** | **4.29 ms** |
| Undo `insertRows` | 3.71 ms | 36.68 ms | 516.99 ms | **2.96 ms** | **3.12 ms** |
| `deleteRows(at=500, n=1)` | 3.26 ms | 32.09 ms | 511.98 ms | **3.16 ms** | **3.46 ms** |
| Undo `deleteRows` | 2.94 ms | 30.63 ms | 474.46 ms | **3.10 ms** | **3.16 ms** |
| Reorder all 50,000 rows | 14.89 ms | 60,005.91 ms | N/A *(O(N²))* | **4.73 ms** | **4.90 ms** |
| Undo 50k-row reorder | 25.26 ms | 60,647.40 ms | N/A *(O(N²))* | **4.20 ms** | **4.37 ms** |
| Edit + Undo + Redo (per cycle) | 13.45 µs *(no eval)* | 503.78 µs | 249.15 ms | **84.28 µs** | **94.86 µs** |

Key takeaways from the Bun comparison:
- **Unified state eliminates sync tax:** `SheetStore` + HyperFormula/IronCalc pay ~724–788 ms just to duplicate 50k rows across two grids, and `insertRows`/`deleteRows` pay 32–551 ms because both stores mutate and rewrite independently. Blood does bulk load in **1.84 ms** over `bun:ffi` (flat `BigInt64Array`) and structural insert/delete in **3.0–4.5 ms** — faster than even the formula-free TS `SheetStore` alone.
- **Full-sheet reorder is night and day:** Reversing 50k rows takes **60 seconds** in HyperFormula (and is `O(N²)` `moveRows` in the IronCalc adapter), **14.9–25.3 ms** in TS `SheetStore` (copying 50k row arrays), and **4.2–4.7 ms** in Blood (`RowSlot` indirection + AST remapping, zero row-buffer copying).
- **Incremental DAG vs full-workbook recalc:** IronCalc calls full `model.evaluate()` per edit (~78–79 ms/edit on 50k rows); HyperFormula takes 162 µs (local) / 18.0 ms (4×50k ranges); Blood's two-tier DAG + streaming `PackedI64` range evaluator takes **28.8 µs** (local) / **0.71 ms** (4×50k ranges).
- **Where JS in-process still wins (and why):** Viewport reads (`50×5` cells) take **6.2 µs** in JS `SheetStore` vs **32.4 µs** across `bun:ffi` because our FFI probe serializes and `JSON.parse`s JSON on every read; native Blood without JSON is **7.2 µs**, so a compact binary viewport buffer would close most of that FFI gap while still being 0.03 ms vs a 16.6 ms frame budget.
- **Quick win already visible for TS `SheetStore`:** `getPhysicalRowForRowId` currently uses `rowIds().indexOf(id)` (`O(N)` → **47.7 µs/lookup** at 50k rows) vs **0.20 µs** in Blood FFI (`Map<RowId, u32>`). Adding a `Map<RowId, PhysicalRowIndex>` in `state.ts` would immediately fix that in the existing TS core too.

## 50,000-Row Release Benchmark Results (Windows x86-64, Blood v0.0.28)

Dataset: 50,000 rows × 4 `PackedI64` columns + 200 sparse row-height overrides + 1,000 row formulas (`=A{r}+B{r}*2`) + 5 cross-sheet range formulas (`SUM`, `AVERAGE`, `MIN`, `MAX` over `A1:A50000`, `SUM` over `E1:E1000`):

| Operation | Measured Time | Notes |
| --- | --- | --- |
| Bulk load 50k × 4 (`PackedI64`) | **0.341 ms** | 0 extra heap allocs during load |
| `RowId` `O(1)` lookup (50,000 lookups) | **0.944 ms** | **~19 ns/lookup** |
| Parse + DAG + Eval (1k row + 5×50k ranges) | **4.143 ms** | 1,005 dirty cells, exact `SUM=1250025000` |
| Incremental edit (1 row + 1k `SUM`) | **27.33 µs/op** | 2.733 ms for 100 edits |
| Incremental edit (4× 50k cross-sheet ranges) | **0.745 ms/op** | 14.897 ms for 20 edits (200k range cells/edit) |
| Viewport slice read (50×5 + sparse metrics) | **7.20 µs/op** | 7.209 ms for 1,000 reads (~138k reads/sec) |
| Structural `insert_rows(at=500, count=1)` | **4.287 ms** | Shifts 500 ASTs + 49.5k `RowId`s + recalc |
| Undo / Redo `insert_rows` | **3.118 ms / 3.038 ms** | Compact AST patches, no matrix snapshot |
| Structural `delete_rows(at=500, count=1)` | **3.461 ms** | Compact 1-row + AST-patch undo entry |
| Undo `delete_rows` | **3.155 ms** | Restores deleted row + ASTs |
| Full 50,000-row reorder (reverse) | **4.900 ms** | `RowSlot` indirection: zero row-buffer copying |
| Undo 50,000-row reorder | **4.372 ms** | Restores order + remapped ASTs |
| Cell edit + Undo + Redo cycle | **94.86 µs/op** | 9.486 ms for 100 full cycles |

Artifact sizes:
- `ps_engine.dll` (native Windows x64 `cdylib`, full engine + runtime): **439 KB**
- `ps_engine.h` (auto-generated C11 header): **2.98 KB**

## Feasibility Assessment

### 1. Ergonomics & Language Fit
- **Strong fit for a spreadsheet engine:** Zero-GC deterministic memory with no lifetime annotations (`view`/`mut`/`move` + inline 23-byte `str` + 24-byte `Vec`/`Map`), fast incremental `blood check` (~0.2–1s), and remarkably clear compiler diagnostics that caught escaping borrowed slices, unnecessary clones, and move-in-closure errors directly.
- **No-`unsafe` FFI handle table:** `std.hot.try_box_new` / `try_with_box_mut` let us expose the stateful `Workbook` over C ABI and WASM with **zero `unsafe`** and automatic trap protection (`blood_last_trap_code()`).
- **Quirks encountered:**
  - `match` cannot mutably borrow inside enum variants; `std.mem.replace` + `match move` is the idiomatic workaround (clean and zero-copy for `Vec` headers).
  - Closures passed to `Map.modify` cannot move captured owned values (needed a small `remove` + `insert` helper for replacing `ExprArena` in-place).
  - String interpolation treats `$` specially (`r"..."` or `$$` required for Excel `$A$1` literals).

### 2. Integration Boundaries (Web vs Desktop)
- **Web (`peculiar-sheets`):** Compile `ffi/` with `--target wasm32-unknown-unknown --emit cdylib` and drive it from a thin TS adapter using batch command ingress + `ps_read_viewport_json` (or binary `bind.Pack` viewport buffer) + dirty cell/row sets. Eliminates `replaceSheet`/`serializeSheet` completely.
  - **Windows toolchain note:** Visual Studio 2022's bundled `clang.exe` does **not** include the LLVM `wasm32` backend, so `--target wasm32-unknown-unknown` fails until upstream LLVM (`winget install LLVM.LLVM` or `scoop install llvm`, setting `BLOOD_CC` + `BLOOD_WASM_LD`) is installed. Native Windows `cdylib` (`ps_engine.dll`) builds out of the box with VS 2022 LLVM.
- **Native Desktop App:** Three clean paths share the exact same `engine/` package:
  1. **Direct Blood native UI (`pkg/ui`):** Blood ships a first-party GPU-accelerated native desktop UI framework (`pkg/ui` + `ui.app.run`) that imports `engine` directly with zero FFI serialization overhead. (Note: `pkg/ui` on Windows is still marked experimental in Blood `0.x`.)
  2. **Native C-ABI shared library (`ps_engine.dll` / `.dylib` / `.so` + auto-generated `ps_engine.h`):** Ready today for Rust/Tauri, C++, Zig, Swift, or Bun/Electron native addons (`bun:ffi` verified end-to-end).
  3. **JSON/binary IPC sidecar:** Compile `engine` into a tiny native executable talking over stdio/named pipes if process isolation is desired.

### 3. Pre-Alpha Risks & Recommendation
- **Risks:** Blood `v0.0.28` is explicitly pre-alpha with **no backward compatibility before 1.0** (though `blood rewrite --to X.Y.Z` automates migrations), Windows support is still labeled experimental (`pkg/ui` Windows CI is catching up to store rewrites, `blood toolchain install` isn't on Windows yet), the ecosystem has no third-party spreadsheet/Excel parser crates yet (you own Excel function parity: date serials, locale parsing, array formulas, `XLOOKUP`/`INDEX`/`MATCH`, etc.), and the ownership checker has documented pre-alpha soundness gaps.
- **Verdict:** **Technically very promising — performance, binary size (439 KB DLL), zero-`unsafe` C-ABI ergonomics, and compiler speed all exceeded expectations.**
  - **Near-term recommendation:** Keep `peculiar-sheets`'s architectural boundary (unified batch command ingress + viewport-slice reads + fine-grained dirty sets + AST-native structural ops) engine-agnostic, and treat this Blood engine as a serious contender for the next-gen desktop-first engine (especially if paired with `pkg/ui` once Blood's Windows UI CI stabilizes, or embedded via `ps_engine.dll`/WASM). For immediate production stability in `peculiar-sheets` web today, Rust+WASM remains lower-risk on toolchain/compatibility stability, whereas Blood is compelling if you are willing to track `0.x` releases for its faster compile loop, smaller WASM/native footprint, and unified language+native-UI stack.
