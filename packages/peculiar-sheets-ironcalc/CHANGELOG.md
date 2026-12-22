# Changelog

## Unreleased

- Sort rows into the requested order. `reorderRows` read the order backwards, so
  any sort that was more than a set of swaps put rows in the wrong place.
- Shrink a range that loses its first or last row instead of leaving
  `=SUM(A1:#REF!)`.

## 0.17.0 - 2026-11-05

- Admit core `0.17.x`, compiled for Solid `2.0.0-rc.20`, alongside existing
  supported core versions. The adapter itself is unchanged.

## 0.16.0 - 2026-11-02

- Admit core `0.16.x`, compiled for Solid `2.0.0-rc.20`, alongside existing
  supported core versions.
- Upgrade IronCalc WASM to `0.9.1` and use its `moveRows` API for row reordering.
- Update build tooling and the packed dependency compatibility gate.

## 0.15.0 - 2026-10-01

- Admit `peculiar-sheets@^0.15.0`, built for Solid `2.0.0-rc.9`, and update the
  packed-manifest compatibility gate. Retain the existing core peer ranges;
  the adapter remains runtime-neutral and does not import Solid.


## 0.14.0 - Unreleased

- Explicitly admit `peculiar-sheets@^0.14.0`, retaining compatibility with core
  `0.11.x`, `0.12.x`, and `0.13.x`.
- Align the adapter version and installation documentation with core `0.14.0`.
- Keep the runtime implementation and IronCalc dependency unchanged from `0.13.0`.

## 0.13.0 - 2026-09-10

- Explicitly admit `peculiar-sheets@^0.13.0` (Solid 2), retaining compatibility
  with core `0.11.x` and `0.12.x`.
- Keep the adapter runtime-neutral and core as a peer; validate the packed manifest
  and JavaScript. Upgrade the build and document Solid 2 engine ownership.
- Publish the regular release on the `latest` npm tag.

## 0.11.1

- Replace leaked `workspace:*` Peculiar Sheets metadata with the public `0.11.x` peer range.
- Add a packed-manifest gate that rejects workspace protocols and dependency-boundary drift.

## 0.11.0

- Initial IronCalc WASM formula-engine adapter for Peculiar Sheets.
