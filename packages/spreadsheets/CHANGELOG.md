# Changelog

All notable changes to `peculiar-sheets` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Undo and redo in a workbook take the newest change first, whether it is an
  edit or a row change. Undoing a row insert, delete or sort used to come before
  undoing later edits and discarded them for good. A row change that is undone
  from another sheet, or with `coordinator.undo()`, now keeps later edits and
  moves them and their references along. A new edit or row change clears redo.
- Sheets with `rowIds` keep their undo history when the host applies a workbook
  change.
- Inserting and deleting rows, and filling, rewrite only real references. Text,
  function names such as `LOG10`, and other sheets are left alone, and whole
  rows and quoted sheet names are understood.
- Deleting the first or last row of a range shrinks the range instead of putting
  `#REF!` in it.
- Pasting a copied formula moves its relative references. Cut formulas keep them.
- Pasting from Excel or Google Sheets no longer clears the cell below, and keeps
  quoted cells with line breaks or tabs in one cell. Copying quotes such cells.
- Ctrl+click and Cmd+click add a range to the selection, also on row and column
  headers. Delete clears every range. Cut clears only the range it copies.

### Changed

- Filling a formula also moves its references to other sheets, and a reference
  that would leave the sheet becomes `#REF!`.

## [0.17.0] - 2026-11-05

### Changed

- Rework rendering for speed and memory: reuse viewport row owners and column
  slots, virtualize headers with the body, share cell geometry through CSS
  variables, observe row revisions lazily, and keep unchanged row geometry
  across controlled data replacements. Owned rows store long blank tails and
  integer rows compactly; snapshots and history still expose complete data.
- Commit distinct batch writes in one fused pass. Undo history retains forward
  mutation records and derives inverses when undoing.
- Promote `.se-viewport` to an accelerated scroll layer
  (`will-change: scroll-position`) for smoother native wheel scrolling.
- Default plain-text cells add the `se-cell--text` class and use block layout.
  The `.se-cell__text` span is still rendered but uses `display: contents`, so
  box styles on it (padding, border, background) no longer apply; style
  `.se-cell` or `.se-cell--text` instead. Custom renderers and style hooks keep
  the previous flex layout.
- `onOperation` listeners receive detached copies of mutation records and may
  mutate them without affecting undo or redo.

The component, controller, and stylesheet import APIs are unchanged.

### Fixed

- Accept CRLF line endings when pasting tab-separated clipboard data.
- Include the sticky header's offset when revealing the focused row, so the
  focused last row stays visible when insertions grow the scroll area.

## [0.16.0] - 2026-11-02

### Changed

- Require Solid `2.0.0-rc.20` peers and compile with its matching compiler and
  Babel plugin; upgrade the Vite plugin to `3.0.0-next.55` and the Solid router
  and testing library to their latest compatible release candidates.
- Update dependency versions across the workspace, including TypeScript 7,
  Vite 8.3, Vitest 5.0.5, TanStack Virtual 3.19, and HyperFormula 3.5.
- Accept readonly effect snapshots and explicitly read imperative measurement
  snapshots without tracking. Preserve virtual row DOM using index keys while
  updating row positions and sizes reactively.
- Add a production browser-suite command and update the isolated consumer and
  package gates for rc.20. See `docs/solid-rc20-upgrade.md`.
- Provide a type declaration for the stylesheet export so TypeScript 7 consumers
  can keep importing `peculiar-sheets/styles` with side-effect import checking.

## [0.15.0] - 2026-10-01

### Changed

- **Breaking runtime compatibility:** require exactly `solid-js@2.0.0-rc.9`,
  `@solidjs/web@2.0.0-rc.9`, and `@solidjs/signals@2.0.0-rc.9`; compile the
  distribution for rc.9 with matching Solid compiler/signals packages and
  `@solidjs/vite-plugin@3.0.0-next.44`.
- Keep synchronous command state separately from Solid's flushed render state.
  rc.9 intentionally hides unflushed writes from `latest()`; controller editing,
  row operations, identity reconciliation, sizing, and undo/redo remain readable
  in the same turn while render notifications retain normal batching.
- Prepare the companion IronCalc and private HyperFormula packages at `0.15.0`.

### Fixed

- Emit rc.9's `_$$<event>` delegated handler keys, restoring keydown, input,
  mousedown, click, and contextmenu handling in rc.9 applications. Consumers can
  remove their patch of rc.7's `$$<event>` assignments after upgrading.
- Validate rc.9 peers and delegated event keys in the packed distribution.


## [0.14.0] - Unreleased

### Changed

- Prepare the core and optional IronCalc adapter as aligned `0.14.0` releases
  on the `latest` npm tag and update installation documentation.
- Retain the Solid `2.0.0-rc.7` runtime and public API from `0.13.0`.
- See `docs/release-0.14.0.md` in the repository for validation and publication
  commands.

### Fixed

- Declare `@solidjs/signals@2.0.0-rc.7` as an exact peer alongside `solid-js`
  and `@solidjs/web`, keeping a clean npm installation on the tested reactive
  engine instead of resolving a later RC through Solid's transitive range.
- Extend the packed-manifest gate to validate the signals peer and keep it external.

## [0.13.0] - 2026-09-10

### Changed

- Upgrade `better-result` from 2.x to `3.0.1` and migrate internal tagged errors
  to its stable v3 API.
- **Breaking runtime compatibility:** requires exactly `solid-js@2.0.0-rc.7` and
  `@solidjs/web@2.0.0-rc.7`. Solid 1 applications must remain on `0.12.4`.
- Compile distributed JavaScript with `@solidjs/compiler@2.0.0-rc.7`; keep both
  Solid packages external. Web JSX types now come from `@solidjs/web`.
- Replace the Solid 1 virtualizer adapter with framework-neutral
  `@tanstack/virtual-core@3.17.9`, owned and disposed by the grid.
- Migrate effects to compute/apply phases, lifecycle to `onSettled`, context to
  callable providers, positional lists to `For keyed={false}`, and DOM class,
  boolean-attribute, and ARIA handling to Solid 2 conventions.
- Keep command cell data synchronous with row-granular reactive notifications.
  Read pending command/editor signal values through Solid 2 `latest` so chained
  controller operations, undo/redo, and same-turn editor commits remain coherent.
- Use pnpm as the sole installation lockfile; Bun remains the unit-test runner.

### Fixed

- Cancel search and caret work and remove paste/drag listeners on effect replacement
  or unmount, including conditional rendering under a Solid 2 parent.
- Preserve formula initialization and virtualizer reattachment under lazy routes.

### Validation and migration

- Add Solid 2 component tests and an isolated npm tarball consumer covering rendering,
  controlled props, editing, navigation, selection, paste, history, virtualization,
  remounting, and cleanup. Packed-manifest gates reject old runtime imports.
- The `Sheet` import, controller API, and stylesheet import remain unchanged.
  Remove the isolated Solid 1 rendering bridge and render `Sheet` directly.
- See the README's Solid 2 migration section and `docs/solid-2-release.md` in the
  repository for exact tool versions, verification commands, and limitations.

## [0.12.4] - 2026-08-10

### Fixed

- Retry virtualizer attachment in the next macrotask so a lazy route or Suspense
  lifecycle teardown later in the mount turn cannot leave a visible grid with no
  rendered rows or cells.
- Reproduce the host lifecycle ordering in the production-bundle regression test.

## [0.12.3] - 2026-08-09

### Fixed

- Own row and column virtualizer attachment cleanup at the Grid component boundary so lazy Solid route and Suspense effect lifecycles cannot detach observation from a viewport that remains mounted.
- Detect a live viewport with stale TanStack window, rectangle, or observer state and reattach it before taking the next virtual-item snapshot.
- Cover a formula-enabled Sheet beneath a lazy TanStack Solid route, Suspense transition, and flex-sized container through the Vite production bundle.

## [0.12.2] - 2026-08-09

### Fixed

- Explicitly attach and measure both virtualizers after the scroll viewport mounts, then seed row and column snapshots in the same mount turn. Formula-enabled sheets no longer depend on a later resize, scroll, HMR, or host update to render their initial cells.
- Cover the formula clean-mount path through a Vite production bundle across two fresh documents before editing and evaluating `=1+2`.

## [0.12.1] - 2026-08-09

### Fixed

- Keep row and column virtual-item snapshots reactive during formula-engine initialization, including with SolidJS 1.9.14 and `@tanstack/solid-virtual` 3.13.35, so formula-enabled sheets render on a clean mount.
- Declare the backward-compatible theme defaults through `:where(.se-grid)` so a host class passed through `Sheet.class` overrides `--ps-*` variables regardless of stylesheet order.

## [0.12.0] - 2026-08-09

### Added

- First-class instance theming through documented `--ps-*` CSS custom properties, with the existing dark appearance retained as `.se-grid` defaults.
- `SheetCustomization.getRowClass(rowIndex, context)` for styling a rendered row, its row header, and its visible cells using stable identity and focus/selection/editor state.
- `SheetProps.emptyState` JSX slot with the existing `No data` fallback.
- `SheetProps.ariaLabel`, focused-cell `aria-activedescendant`, cell selection/read-only state, labeled editors, active-row states, forced-color focus fallbacks, and reduced-motion handling.
- A host-themed showcase sheet demonstrating focused-row styling without internal selector overrides.

### Changed

- Tab and Shift+Tab now leave the sheet at the trailing/leading cell instead of clamping focus inside the grid. In-grid Tab movement remains one column at a time and does not wrap rows.
- Enter and Shift+Enter now move vertically after every inline edit commit, including formula text.

### Fixed

- Apply the existing `Sheet class` prop to the actual `.se-grid` root.
- Enforce sheet-level read-only mode in the central edit-entry path, including imperative and formula-bar entry.
- Apply focused, selected, editing, and active-row DOM/CSS states to rendered virtual cells rather than relying only on the selection overlay.
- Remove host-specific example selectors from the reusable package stylesheet.

## [0.11.1] - Unreleased

### Performance

- Replace quadratic controlled row-identity reconciliation with one batched host replacement.
- Preserve the sparse fast path for stable row identities and cell-only updates.

### Fixed

- Normalize selection, editing state, row revisions, sizing metadata, and history after wholesale host replacement.

## [0.11.0] - Unreleased

### Changed

- **Breaking (dependency graph):** `hyperformula` is no longer a production or peer dependency of `peculiar-sheets`. The packed core installs without HyperFormula.
- Formula evaluation remains available through the optional duck-typed `formulaEngine` / workbook APIs. Hosts that need HyperFormula must install it directly.
- Added an engine-neutral `FormulaEngine` contract and kept direct HyperFormula instances source-compatible through `adaptHyperFormula`.
- Added the separately installed `peculiar-sheets-ironcalc` adapter as the recommended formula path, including asynchronous WASM initialization, typed value reads, batched recalculation, row operations, subscriptions, and disposal.
- Package description and keywords no longer imply a bundled formula engine.
- Added `pnpm --filter peculiar-sheets pack:check` to reject packed manifests that reintroduce HyperFormula as a production or peer dependency.

### Migration from 0.10.x

- Formula-free hosts can upgrade without application-code changes.
- Formula hosts can install `peculiar-sheets-ironcalc@0.11.1` and initialize it before rendering. Existing HyperFormula hosts can instead add `hyperformula@^3.0.0` directly; their component and coordinator calls remain valid.

### License note

- The copyright holder has authorized the formula-free `peculiar-sheets` core under MIT.
- HyperFormula remains GPL/commercial licensed and is not part of the core distribution.

## [0.10.1] - 2026-07-16

### Added

- `WorkbookStructuralRollbackError` when structural rollback itself fails (`engineInconsistent: true`)
- Optional `FormulaEngineConfig.onEngineContentChanged` so workbook integrations can invalidate engine-content snapshot caches after bridge writes

### Changed

- Failed workbook structural ops (`insertRows`, `deleteRows`, `setRowOrder`) and failed undo/redo restores are atomic: engine sheets, caches, and history stay unchanged, and subscribers do not receive a `WorkbookStructuralChange`
- Internal undo/redo history retains only sheets whose serialized content changed; public `WorkbookStructuralChange.snapshots` remains an all-registered-sheet payload
- Structural happy path serializes each registered sheet once; rollback capture reuses confirmed caches instead of a second full-workbook serialize

## [0.10.0] - 2026-07-16

### Added

- `SheetController.setCellValues(writes)` for bulk host cell updates that share one formula sync, store update, undo entry, and `batch-edit` operation
- Exported `CellWrite` type for the batch write API
- Browser benchmark suite (`apps/benchmarks`, `benchmarks/run.ts`) comparing peculiar-sheets with AG Grid and Handsontable across mount, scroll, and write scenarios

### Changed

- Grid lifecycle diagnostics and row-revision / search reactivity coverage for the batch write path

## [0.9.1] - 2026-07-11

### Fixed

- Harden `setCells` rollback so failed batch formula sync does not leave partial engine/store state; keep batch error details internal
- Make undo/redo commit only after formula synchronization succeeds (atomic history + engine)

### Performance

- Sync mutation batches without rewriting the full sheet into HyperFormula
- Make row metrics sparse so large grids do not allocate dense height maps up front

### Changed

- Extract a Grid mutation coordination seam used by transactional history and batch sync paths

## [0.9.0] - 2026-06-11

### Added

- Workbook coordinator deepened into discrete modules for registry, history, and structural engine coordination

### Changed

- Replace non-null assertions with explicit guards and branded errors across internal boundaries
