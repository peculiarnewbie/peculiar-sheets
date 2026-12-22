# IronCalc, patched

The formula engine of the spreadsheet app: [`@ironcalc/wasm`](https://github.com/ironcalc/IronCalc)
0.9.1 with the changes in `patches/`. The published libraries in this repository use the original.

| Patch                   | What it does                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `1-times-to-the-second` | Shows times by the nearest second. `13:00 - 6:00` showed as `6:59`, and `9:00 - 17:31` as `-9:29`. This covers `TEXT` as well. |
| `2-rows-a-filter-hides` | Adds `setFilteredRows(sheet, rows)`, so that `SUBTOTAL` leaves out rows that the app's filter hides.                           |

Neither changes how documents are stored, so both engines read each other's files.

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
