# IronCalc, patched

The formula engine of the spreadsheet app: [`@ironcalc/wasm`](https://github.com/ironcalc/IronCalc)
0.9.1 with the changes in `patches/`. The published libraries in this repository use the original.

| Patch                      | What it does |
| -------------------------- | ------------ |
| `1-times-to-the-second`    | Shows times by the nearest second. `13:00 - 6:00` showed as `6:59`, and `9:00 - 17:31` as `-9:29`. This covers `TEXT` as well. |
| `2-rows-a-filter-hides`    | Adds `setFilteredRows(sheet, rows)`, so that `SUBTOTAL` leaves out rows that the app's filter hides. |
| `3-locales`                | Has 61 locales instead of six. Adds `setDisplayLocale(id)`, which changes how values are shown but not how formulas are written, and `getLocaleInfo(id)`. |
| `4-conditional-formatting` | A rule for whole columns no longer colours a million rows on every calculation. Rules with the same look share one style. “Cell is…” rules also compare texts and booleans, and references in them move along with the cells. Adds `getOwnCellStyle`, the style without what rules make of it. |
| `5-number-formats`         | Shows `-1` as `-1` in the format `0`, where the sign was lost, and rounds halves away from zero (`0.125` as `0.13`). Understands currency symbols of several letters, as in `[$CHF-807]`. Groups of two digits, as in 12,34,567 in India. Spaces that do not break are fine in a format. |
| `6-moved-cells`            | Inserting or removing rows and columns typed the cells after them again. That made a number of the text `'007`, a formula of `'=A1` and links of plain addresses, and lost links next to each other. |
| `7-hiding-next-to-merged-cells` | Hiding rows or columns failed halfway if a merged cell reached into the next one, or if the last one of the sheet was among them. |
| `8-only-what-changed`      | Adds `evaluateCells(cells)`, which evaluates only what depends on cells with other contents. Before, every edit evaluated all formulas. It falls back to that for loops, for arrays that find their way blocked and for edits to an array. |
| `9-shared-searches`        | Lookups and functions with criteria (`VLOOKUP`, `XLOOKUP`, `MATCH`, `SUMIFS` and the like) that search the same cells share an index of them. Comparing two numbers no longer turns both into text, and whole columns such as `A:A` are only read as far as they are used. |

None changes how documents are stored, so both engines read each other's files.

## Building

`pkg/` is committed, so nobody needs Rust to build the app. To build it again:

```sh
./build.sh /some/new/folder          # TEST=1 also runs the engine's own tests
```

## Moving to a newer IronCalc

1. Drop the patches it already contains. Without any left, go back to `@ironcalc/wasm`.
2. Set `COMMIT` in `build.sh` to what the new version was built from. The `.cargo_vcs_info.json` in
   the `ironcalc_base` crate on crates.io says which one that is.
3. Build, and set `ironcalc` in `packages/sheet-xlsx/Cargo.toml` to the same version: the two exchange
   documents as raw bytes.
