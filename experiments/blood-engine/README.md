# Blood Sheets: Spreadsheet Engine, Server, CLI and Desktop App

An experiment: a spreadsheet engine in **Blood v0.0.28** that keeps cells, formulas, formats and undo history in one place, and the programs around it. The engine runs inside a native desktop app, a local server that agents and the app share, a command line tool, a native library and a WebAssembly module for `peculiar-sheets` on the web.

Blood is pre-alpha and promises no compatibility before 1.0.

## Workspace Layout

`workspace.blood` has seven members:

| Member | What it is |
| --- | --- |
| `engine/` | The engine. No capabilities, no FFI, no `unsafe` |
| `ffi/` | C ABI and WebAssembly exports: `ps_engine.dll` and `ps_engine.wasm` |
| `protocol/` | Requests and answers between server and clients, as JSON over HTTP, and the client |
| `server/` | `ps_server`: holds the open documents, on `127.0.0.1` |
| `cli/` | `ps_cli`: commands for terminals and agents, and an MCP server on stdin and stdout |
| `desktop/` | `ps_desktop`, packaged as `BloodSheets.exe`: the app, drawn by Blood's `pkg/ui` |
| `bench/` | 50,000-row benchmark |

Beside them, `ts/` has the WebAssembly client and the adapters for `peculiar-sheets`, and `scripts/` has the Linux build, the Windows package and the benchmark runner.

## The Engine

### How It Stores a Workbook

- **Cells** are stored by column, in chunks of 1,024 row slots (`col_store.blood`). A chunk takes the form that suits its content: 4 bytes per cell if all are texts, 9 for anything else, or a list if there are only a few. Inserting, deleting and sorting rows moves no cells, and neither does inserting or deleting columns.
- **Texts** are in an append-only pool of segments, and a cell holds the number of its text, a `StrId` (`string_pool.blood`).
- **Formulas** that are copies of each other share one template (`templates.blood`). Which cell has which template is kept in tiles of 256 row slots per column (`formula_tiles.blood`).
- **Dependencies** of copied formulas follow from one rule for all of them (`dep_rules.blood`). Only the other formulas have entries of their own in the graph (`depgraph.blood`). An edit recalculates only what depends on it.
- **Formats** are kept once per workbook, and cells refer to them by a `u16` number (`styles.blood`).
- **Undo** covers cells, structure and formats, and also copying, moving and renaming sheets. History keeps what changed, not copies of the sheet.

### What It Calculates

- **238 functions**, listed in `function_catalog.blood`
- Dynamic arrays that spill, such as `FILTER`, `SORT`, `UNIQUE` and `SEQUENCE`, and `SPARKLINE` for a small chart in a cell
- Ranges across sheets (`SUM(Jan:Dec!B4)`), computed ranges (`A1:INDEX(...)`), whole rows and columns, names, and table references (`Sales[Q4]`)
- Circular formulas by iteration, if that is switched on. Otherwise they give `#CYCLE!`

### Files

- **`.xlsx`**: read and written, with formats (fonts, rich text runs, indent, rotation, conditional number-format colors and fractions), merges, tables, filters, conditional formats (including icon sets), validations, links, comments, sheet protection, embedded images, charts (including combo dual-axis charts) and OOXML (ECMA-376) pivot tables. Unknown parts such as themes and page setup are kept and saved again.
- **`.ods`**: OpenDocument Spreadsheet reader (sheets, typed cells, OpenFormula → A1 translation, merges, styles, hidden rows/cols/sheets, notes, links, AutoFilter, freeze panes)
- **`.pswb`**: a binary snapshot of the workbook (v10, also used for atomic autosave crash recovery)
- **CSV / TSV**: configurable import (auto-delimiter, UTF-8 / Windows-1252 / Latin-1, skip rows, typed parsing, live preview) and export
- **PDF**: export only

## The Programs

- **Desktop app**: a native window, drawn with Direct3D 12 on Windows, and with Vulkan through `wgpu-native` on Linux, including Wayland. It opens its document in the server, so edits by an agent show up in the window and share its undo history. Cells that an agent has just changed are marked for a moment. Without a server it works alone.
- **`ps_server`**: started by the app or the command line when needed.
- **`ps_cli`**: `inspect`, `read`, `set`, `eval`, `audit`, `convert`, `protect`, `image` and more; see `ps_cli --help`. `ps_cli mcp` is an MCP server with 16 tools:

  ```powershell
  claude mcp add sheets -- "C:\path\to\ps_cli.exe" mcp
  ```

- **`ps_engine.wasm`**: imports nothing from its host. The build in `apps/solid-sheet-www/public/` is 1.44 MB uncompressed.

## Building and Testing

### Windows

```powershell
$blood = "$env:LOCALAPPDATA\Programs\Blood\bin\blood.exe"

& $blood check

# The programs. The tests of the desktop app start the server from server/out, so build that first
& $blood build server.main --release -o server/out/ps_server.exe
& $blood build cli.main --release -o cli/out/ps_cli.exe
& $blood build desktop.main --release -o desktop/out/ps_desktop.exe

# All tests, or those of one member
& $blood test
& $blood test desktop --engine native

# The native library with its C header, and a test of it from Bun
& $blood build ffi --emit cdylib --emit-header out/ps_engine.h -o out/ps_engine.dll
bun run probe-native-ffi.ts

# A zip with the three programs and a sample workbook
.\scripts\package-windows.ps1
```

The WebAssembly build takes `--target wasm32-unknown-unknown --emit cdylib`, and an LLVM with the `wasm32` backend, which the one in Visual Studio 2022 lacks. Install LLVM, and set `BLOOD_CC` and `BLOOD_WASM_LD`.

### Building the Apps on Linux

`scripts/build-linux.sh` builds `ps_server`, `ps_cli` and `ps_desktop` with Blood v0.0.28. The desktop app needs a Vulkan driver, [wgpu-native v29](https://github.com/gfx-rs/wgpu-native/releases) unpacked in `~/.local/wgpu-native` (or `$WGPU_NATIVE`), and the development packages for Wayland, XCB, xkbcommon, FreeType, HarfBuzz and Fontconfig. When it runs, it uses `zenity` for file dialogs and `xdg-open` for links. Most icons are vectors that the app draws itself, so they need no icon font. Install Noto Sans for numbers and italics, and DejaVu Sans for the few symbols that are still text, such as check marks.

### Tests

| Member | Tests | What they cover |
| --- | ---: | --- |
| `engine` | 601 | Functions, structure, files (`.xlsx`, `.ods`, `.pswb`, CSV, PDF), undo, and 42 fuzz tests |
| `desktop` | 535 | The app's own drawing and input code without a window, and live mode against a real `ps_server` |
| `server` | 70 | HTTP API, MCP, recovery, protection, images, and concurrent clients |
| `cli` | 61 | Commands, options and output |
| `protocol` | 34 | Encoding, imports, recovery, and finding the server |
| `ffi` | 13 | The binary interface |
| **Total** | **1,314** | |

All of them passed on Windows on 2027-01-02. The desktop tests use no GPU, so they do not show that the real window draws correctly. `ts/` has 63 more tests for Bun, which need the packages of this repository installed and `out/ps_engine.wasm`.

## Benchmarks

Seven workloads on Windows 11 with 32 logical processors, run on 2027-01-01 with commit `f3e334b`, against IronCalc, HyperFormula, LibreOffice, calamine with rust_xlsxwriter, and others. Times are medians, mostly of 5 runs. All 135 checks of the results against separately computed values passed, in every run.

Of 46 measurements that have a competitor, this engine was ahead of the best one in **44**, tied in 0 and behind in **2**. Counting only the 27 whole operations that were timed, it was ahead in all 27. The 46 overlap, so they are not independent tests. Some competitor values come from earlier runs on the same machine.

| Operation | This engine | Best competitor |
| --- | ---: | ---: |
| Enter and calculate 50,000 rows with 210,000 formulas | **311 ms** | 1,224 ms (IronCalc) |
| Load the same as `.xlsx` and calculate | **521 ms** | 1,046 ms (LibreOffice) |
| Edit a cell with 10,004 dependents | **4.2 ms** | 27.9 ms (HyperFormula) |
| Insert a row in that workbook | **0.69 ms** | 13.3 ms (HyperFormula) |
| Save it as `.xlsx` | **165 ms** | 789 ms (IronCalc) |
| Peak memory when loading it | **31.5 MB** | 37.8 MB (IronCalc) |
| 10,000 lookups over 50,000 rows, entered and calculated | **53.7 ms** | 4,338 ms (LibreOffice, recalculation only) |
| 600 formulas such as `SUMIFS` over 50,000 rows, entered and calculated | **44.2 ms** | 255 ms (LibreOffice, recalculation only) |
| Read 750,000 texts from `.xlsx` | **470 ms** | 567 ms (calamine) |
| Insert a column in 2,000 × 200 cells | **15.3 ms** | 68.7 ms (HyperFormula) |
| Plain data entry of the first workload | 13.8 ms | **8.57 ms** (IronCalc) |
| Plain data entry, 2,000 × 200 decimals | 27.3 ms | **9.93 ms** (IronCalc) |

The last two rows are the two losses. They are the part of entering a workbook before anything is calculated.

Known weak spots in that run:

- An edit of a document that is being saved waits for the save: 122 ms at the median for a 50,000-row file. Reading does not wait.
- Searching 750,000 cells takes about 270 ms.
- The app reserves much more private memory than it uses: 534 MB, with a working set of 143 MB.
- The first edit inside a copied range of 50,000 × 10 cells took 57.5 ms, as the whole range was read then. This has been fixed since: only the edited row is kept. That step alone now takes 3 to 13 µs, against 61 to 64 ms for reading the whole range (release build, 8 runs, 2027-01-02).

`scripts/run-benchmarks.ps1` runs a smaller comparison. The programs for the other libraries are not part of this repository.

## Notes on Blood

- The ownership checker and the compiler's messages catch many mistakes early, and checking the whole workspace takes seconds.
- The C ABI needs no `unsafe`: `std.hot.try_box_new` and `try_with_box_mut` keep the workbook behind a `u64` handle.
- `match` cannot borrow mutably inside enum variants. `std.mem.replace` with `match move` does the same without copying.
- `$` begins an interpolation in strings, so Excel references such as `$A$1` need `r"..."` or `$$`.
