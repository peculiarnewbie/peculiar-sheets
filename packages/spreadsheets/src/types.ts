import type { JSX } from "@solidjs/web";
import type { WorkbookSheetBinding } from "./workbook/types";
import type { SheetBackend } from "./core/backend";
import type {
	ColumnIndex,
	FormulaSheetId,
	PhysicalRowIndex,
	RowId,
	VisualRowIndex,
} from "./core/brands";

// ── Cell Primitives ──────────────────────────────────────────────────────────

export type CellValue = string | number | boolean | null;

export interface VisualCellAddress {
	row: VisualRowIndex;
	col: ColumnIndex;
}

export interface PhysicalCellAddress {
	row: PhysicalRowIndex;
	col: ColumnIndex;
}

/** @deprecated Use VisualCellAddress or PhysicalCellAddress instead. */
export type CellAddress = VisualCellAddress;

export interface CellRange {
	start: VisualCellAddress;
	end: VisualCellAddress;
}

/** A visual cell write used by the imperative batch mutation API. */
export interface CellWrite {
	row: number;
	col: number;
	value: CellValue;
}

// ── Selection ────────────────────────────────────────────────────────────────

export interface Selection {
	/** All selected ranges (supports multi-range via ctrl+click). */
	ranges: CellRange[];
	/** Where selection started. */
	anchor: VisualCellAddress;
	/** Where selection ends (for shift-extend). */
	focus: VisualCellAddress;
	/** Cell currently in edit mode, if any. */
	editing: VisualCellAddress | null;
}

// ── Sorting ──────────────────────────────────────────────────────────────────

export type SortBehavior = "external" | "view" | "mutation";

export type SortDirection = "asc" | "desc";

export interface SortState {
	columnId: string;
	direction: SortDirection;
}

// ── Column Definitions ───────────────────────────────────────────────────────

/**
 * Base context passed to every column-level hook.
 * `row` is the physical (post-sort) row index; `col` is the column index.
 */
export interface CellContext {
	row: number;
	col: number;
}

/** Context for `ColumnDef.parseValue`. */
export interface ParseValueContext extends CellContext {
	/** The raw cell value immediately before this commit — read fresh from the store. */
	previousValue: CellValue;
}

/** Context for `ColumnDef.renderCell`. */
export interface CellRenderContext extends CellContext {
	/** Raw stored value (pre-format, pre-formula-eval for non-formula cells). */
	value: CellValue;
	/** Result of `formatValue` (or the default stringifier) — always available. */
	formattedText: string;
	/** True when this column / sheet is read-only. */
	readOnly: boolean;
	/**
	 * True while the CellEditor is overlaying this cell (z-index 20). Heavy
	 * renderers should return `null` or a cheap fallback here; the editor input
	 * obscures the cell content, so expensive work would be wasted.
	 */
	isEditing: boolean;
}

export interface ColumnDef {
	id: string;
	header: string;
	width?: number;
	minWidth?: number;
	maxWidth?: number;
	resizable?: boolean;
	editable?: boolean;
	pinned?: "left" | undefined;
	/** Visual group header label (displayed as a spanning row above grouped columns). */
	group?: string;
	/** Logical group ID — columns sharing this get a spanning header. */
	groupId?: string;
	/** App-specific metadata (e.g. mapped, sourceColumn, structField). */
	meta?: Record<string, unknown>;
	sortable?: boolean;
	sortAccessor?: (
		value: CellValue,
		modelRow: number,
		columnId: string,
	) => string | number | boolean | null;

	// ── Custom rendering / value transforms ──────────────────────────────────
	// All optional. See docs/custom-cells.md or README for end-to-end examples.

	/**
	 * Transform a raw CellValue into text for cell rendering AND editor seeding.
	 * Does NOT affect the formula bar, search matching, sort keys, or clipboard
	 * output — those continue to operate on raw/display values.
	 *
	 * Example: strip `NSLOCTEXT("area","id","Save")` down to `"Save"` for display.
	 */
	formatValue?: (value: CellValue, ctx: CellContext) => string;

	/**
	 * Commit-time parser for editor input. Receives the raw editor text plus the
	 * previous raw cell value, so structural metadata (e.g., an NSLOCTEXT
	 * wrapper) can be preserved across edits.
	 *
	 * Only runs on editor commit — NOT on paste, autofill, delete, or external
	 * writes. Those keep writing literal values.
	 *
	 * Should be idempotent: committing an unchanged formatted text should
	 * return a value `===`-equal to `ctx.previousValue` so the no-op
	 * short-circuit in `commitCellEdit` engages.
	 *
	 * **Required when `formatValue` is set** — without it, committing unchanged
	 * formatted text would overwrite the raw wrapper. A development-mode
	 * console warning fires if this invariant is violated.
	 */
	parseValue?: (text: string, ctx: ParseValueContext) => CellValue;

	/**
	 * Replace the inner `<span class="se-cell__text">` with custom JSX. The
	 * outer `<div class="se-cell">` — which owns selection, pinning, search
	 * highlight, aria, and mouse events — is always preserved, so custom
	 * content cannot break grid invariants.
	 *
	 * The returned JSX inherits the cell's CSS (flex centering, `overflow:
	 * hidden; white-space: nowrap; padding: 0 6px`). Override as needed.
	 *
	 * For expensive content, check `ctx.isEditing` and return `null` when the
	 * editor overlay is active.
	 */
	renderCell?: (ctx: CellRenderContext) => JSX.Element;

	/**
	 * Override the cell's `title` tooltip.
	 * - `undefined` → fall back to the formatted text (current default behaviour)
	 * - `""` → suppress the tooltip entirely
	 * - any other string → use it verbatim
	 */
	getCellTitle?: (value: CellValue, ctx: CellContext) => string | undefined;
}

// ── Events ───────────────────────────────────────────────────────────────────

export type SheetOperation =
	| { type: "cell-edit"; mutation: CellMutation }
	| { type: "batch-edit"; mutations: CellMutation[] }
	| { type: "row-insert"; atIndex: number; count: number }
	| { type: "row-delete"; atIndex: number; count: number }
	| { type: "row-reorder"; mutation: RowReorderMutation };

export interface CellMutation {
	address: PhysicalCellAddress;
	viewAddress?: VisualCellAddress;
	rowId?: RowId;
	columnId: string;
	oldValue: CellValue;
	newValue: CellValue;
	source: "user" | "paste" | "delete" | "formula" | "external" | "fill";
}

export interface RowReorderMutation {
	columnId: string;
	direction: SortDirection | null;
	oldOrder: RowId[];
	newOrder: RowId[];
	indexOrder: PhysicalRowIndex[];
	source: "sort" | "undo" | "redo";
}

export type FillAxis = "vertical";

export type AutoFillMode = "copy" | "linear-series" | "formula-copy";

export interface FillPreview {
	axis: FillAxis;
	source: CellRange;
	extension: CellRange;
	direction: "up" | "down";
}

export interface FillDragState {
	axis: FillAxis;
	source: CellRange;
	handle: "bottom-right";
	origin: VisualCellAddress;
	current: VisualCellAddress;
	preview: FillPreview | null;
}

export interface EditModeState {
	address: VisualCellAddress;
	initialValue: CellValue;
}

export interface ClipboardPayload {
	action: "copy" | "cut" | "paste";
	range: CellRange;
	text: string;
	cells: CellValue[][];
}

export interface ScrollPosition {
	top: number;
	left: number;
	visibleRowRange: [number, number];
	visibleColRange: [number, number];
}

// ── Sizing ───────────────────────────────────────────────────────────────────

export interface SheetSizingState {
	columnWidths: Map<string, number>;
	rowHeights: Map<RowId, number>;
}

export type ResizeAxis = "column" | "row";

export type ResizeMode = "onEnd" | "onChange";

export interface ResizeSessionState {
	axis: ResizeAxis;
	rowTargetId?: RowId;
	columnTargetId?: string;
	startPointerOffset: number;
	startSize: number;
	currentDelta: number;
	previewSize: number;
	isActive: boolean;
}

// ── Sheet Customization ─────────────────────────────────────────────────────
// Provided via SolidJS context so inner components can consume directly
// without prop drilling through Sheet → Grid → GridBody → GridCell.

/**
 * Inline CSS applied to a single cell. Accepts any valid Solid CSS properties
 * (camelCase or kebab-case keys). Commonly used for:
 *
 * - `backgroundColor`, `color` — fills and text color
 * - `border`, `borderTop`, `borderRight`, `borderBottom`, `borderLeft` — per-side borders
 * - `fontWeight`, `fontStyle`, `textAlign` — typography
 *
 * **Layout properties (`width`, `height`, `min-width`, `left`) are always
 * overridden by the grid's own sizing.** Everything else wins over the
 * built-in `.se-cell` stylesheet because inline styles beat class selectors.
 */
export type CellStyle = JSX.CSSProperties;

/** Generic state for a rendered row, independent of host application concepts. */
export interface RowClassContext {
	/** Stable identity for the backing row, including while view sorting is active. */
	rowId: RowId;
	/** Current rendered position after view sorting. */
	visualRowIndex: number;
	/** Backing/model position for this row. This is also passed as `rowIndex`. */
	dataRowIndex: number;
	/** True when this row contains the grid's keyboard-focused cell. */
	containsFocus: boolean;
	/** True when at least one selected range crosses this row. */
	intersectsSelection: boolean;
	/** True when this row contains the active inline editor. */
	containsActiveEditor: boolean;
}

export interface SheetCustomization {
	/** Custom row header label. Return a string to override the default row number. */
	getRowHeaderLabel?: (rowIndex: number) => string;
	/** Optional sublabel shown smaller above the primary row header label. */
	getRowHeaderSublabel?: (rowIndex: number) => string | null;
	/** CSS class applied to the row header cell at the given row index. */
	getRowHeaderClass?: (rowIndex: number) => string;
	/**
	 * CSS class applied to the rendered row, its row header, and every rendered
	 * data cell in that row. `rowIndex` is the backing/model row index; use the
	 * context for the current visual position, stable row ID, and interaction state.
	 */
	getRowClass?: (rowIndex: number, context: RowClassContext) => string | undefined;
	/** CSS class applied to each data cell at the given position. */
	getCellClass?: (row: number, col: number) => string;
	/**
	 * Inline style applied to each data cell at the given position. Called for
	 * every visible cell on every render, so keep the implementation cheap —
	 * for range-based styling use {@link createRangeStyles} which compiles
	 * rules into an O(rules) lookup.
	 */
	getCellStyle?: (row: number, col: number) => CellStyle | undefined;
	/** Override the address label shown in the formula bar (e.g., "A1"). */
	getAddressLabel?: (row: number, col: number) => string;
	/**
	 * Override the reference text inserted when clicking a cell during formula
	 * editing. Receives the editing cell address and the clicked cell address.
	 * Return `null` to use the default behavior (bare A1 reference).
	 */
	getReferenceText?: (
		editingAddress: PhysicalCellAddress,
		clickedAddress: PhysicalCellAddress,
	) => string | null;
	/**
	 * Translate a formula string for display in the formula bar.
	 * Called when showing the formula of the selected cell.
	 * Use this to convert internal/composite references to user-friendly form.
	 */
	translateFormulaForDisplay?: (formula: string, cellRow: number, cellCol: number) => string;
}

// ── Component Props ──────────────────────────────────────────────────────────

export interface SheetProps {
	/** 2D array of cell values [row][col]. */
	data: CellValue[][];
	/** Column definitions in display order. */
	columns: ColumnDef[];
	/** Override row count (for rows beyond data). */
	rowCount?: number;
	/** Row height in px (default 28). */
	rowHeight?: number;
	/** Resize commit timing (`onEnd` by default). */
	resizeMode?: ResizeMode;
	/** When true, no cell editing is allowed. */
	readOnly?: boolean;
	/**
	 * Optional formula-engine integration. Pass a duck-typed engine instance.
	 * Omit for formula-free use.
	 */
	formulaEngine?: FormulaEngineConfig;
	/** Optional headless workbook binding for cross-sheet coordination. */
	workbook?: WorkbookSheetBinding;
	/**
	 * Optional external owner of cells, formulas, row structure, sizes and undo
	 * history. When set, `data` and `rowIds` are ignored (pass `data={[]}`), and
	 * `formulaEngine` and `workbook` must be omitted. Read once, on mount; the
	 * host creates and disposes it.
	 */
	backend?: SheetBackend;
	/** When true, renders a formula bar for the selected cell. */
	showFormulaBar?: boolean;
	/** When true, renders spreadsheet-style row/column reference headers. */
	showReferenceHeaders?: boolean;

	// Event callbacks
	onSelectionChange?: (selection: Selection) => void;
	onOperation?: (operation: SheetOperation) => void | Promise<void>;
	onEditModeChange?: (state: EditModeState | null) => void;
	onClipboard?: (payload: ClipboardPayload) => void;
	onScroll?: (position: ScrollPosition) => void;
	columnSizing?: Record<string, number>;
	onColumnSizingChange?: (next: Record<string, number>) => void;
	rowSizing?: Record<number, number>;
	onRowSizingChange?: (next: Record<number, number>) => void;
	onColumnResize?: (columnId: string, width: number) => void;
	onRowResize?: (rowId: RowId, height: number) => void;
	onSort?: (columnId: string, direction: SortDirection | null) => void;
	onSortChange?: (state: SortState | null) => void;

	sortBehavior?: SortBehavior;
	sortState?: SortState | null;
	defaultSortState?: SortState | null;
	/** Accessible name for the grid (default `"Spreadsheet"`). */
	ariaLabel?: string;
	/** Host-provided JSX shown when there are no rows. Defaults to `"No data"`. */
	emptyState?: JSX.Element;

	/**
	 * Visual and formula-display customization hooks.
	 * Delivered via context — inner grid components consume directly.
	 */
	customization?: SheetCustomization;

	/**
	 * Called before default mousedown handling in Grid.
	 * Return `true` to suppress default behavior (selection, edit commit, etc.).
	 */
	onCellPointerDown?: (address: VisualCellAddress, event: MouseEvent) => boolean;

	/**
	 * Called during mousemove when the mouse is over a cell.
	 * Return `true` to suppress default behavior.
	 */
	onCellPointerMove?: (address: VisualCellAddress, event: MouseEvent) => boolean;

	/**
	 * Host-provided row IDs (e.g. DataTable row names). When omitted, the
	 * sheet auto-generates `"0"`, `"1"`, … Length must match `data.length`
	 * (mismatch throws). Duplicates also throw.
	 *
	 * When set, reconciliation is identity-based: rows are matched by key
	 * rather than index, so discard, reorder, and async host inserts stay
	 * in sync without remounting the sheet.
	 *
	 * Grid-initiated inserts allocate provisional keys (`__ps_pending_N`)
	 * until the host fold supplies the final key via this prop.
	 */
	rowIds?: readonly RowId[];

	/** Imperative handle callback — receives the controller on mount. */
	ref?: (controller: SheetController) => void;

	/** Additional class applied to the `.se-grid` root; CSS variables may be set here. */
	class?: string;
}

// ── Imperative API ───────────────────────────────────────────────────────────

export interface SheetController {
	getSelection(): Selection;
	setSelection(ranges: CellRange[]): void;
	clearSelection(): void;
	scrollToCell(row: number, col: number): void;
	startEditing(row: number, col: number): void;
	stopEditing(commit?: boolean): void;
	getRawCellValue(row: number, col: number): CellValue;
	getDisplayCellValue(row: number, col: number): CellValue;
	getEditorText(): string | null;
	canInsertReference(): boolean;
	insertReferenceText(text: string): void;
	/**
	 * Set (or clear) a cross-sheet reference highlight on this sheet's grid.
	 * Used by composite views to highlight cells in a *different* sheet when the
	 * active editor references them (e.g., typing `=Scratch!A1` in the Data sheet
	 * highlights A1 in the Scratch sheet).
	 */
	setReferenceHighlight(range: CellRange | null): void;
	setActiveEditorValue(value: string): void;
	commitActiveEditor(): void;
	cancelActiveEditor(): void;
	/** Legacy alias for getRawCellValue. */
	getCellValue(row: number, col: number): CellValue;
	setCellValue(row: number, col: number, value: CellValue): void;
	/**
	 * Apply multiple visual cell writes as one formula sync, store update,
	 * undo entry, revision bump, and `batch-edit` operation.
	 * Duplicate addresses use the last supplied value.
	 */
	setCellValues(writes: readonly CellWrite[]): void;
	/** Insert empty rows at the given index, shifting existing data down. */
	insertRows(atIndex: number, count: number): void;
	/** Delete rows at the given index, shifting existing data up. */
	deleteRows(atIndex: number, count: number): void;
	getColumnMeta(columnId: string): Record<string, unknown> | undefined;
	undo(): void;
	redo(): void;
	canUndo(): boolean;
	canRedo(): boolean;
	/** Returns the inner canvas element (`.se-canvas`) for overlay positioning. */
	getCanvasElement(): HTMLElement | null;
}

// ── Formula ──────────────────────────────────────────────────────────────────

export interface FormulaEngineConfig {
	/**
	 * FormulaEngine adapter or a legacy direct HyperFormula instance.
	 * Formula hosts install and initialize their engine explicitly.
	 */
	instance: unknown;
	sheetId?: FormulaSheetId;
	sheetName?: string;
	/**
	 * Called after the bridge successfully mutates engine content. Workbook
	 * integrations use this to invalidate their engine-content snapshot cache.
	 */
	onEngineContentChanged?: () => void;
}

// ── Internal Helpers ─────────────────────────────────────────────────────────

export const DEFAULT_ROW_HEIGHT = 28;
export const DEFAULT_COL_WIDTH = 120;
export const DEFAULT_MIN_COL_WIDTH = 50;
export const HEADER_HEIGHT = 32;
export const GROUP_HEADER_HEIGHT = 24;
