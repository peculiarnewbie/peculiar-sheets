import type { CellValue } from "../types";
import type { RowId } from "./brands";

/** One cell write at a physical (model) position. */
export interface SheetBackendCellWrite {
	row: number;
	col: number;
	value: CellValue;
}

/** Raw content of one cell before and after a history step. */
export interface SheetBackendCellChange {
	row: number;
	col: number;
	oldValue: CellValue;
	newValue: CellValue;
}

/** What an undo or redo did, so the sheet can notify its host. */
export type SheetBackendTransition =
	| { type: "cells"; changes: readonly SheetBackendCellChange[] }
	| { type: "row-insert"; atIndex: number; count: number }
	| { type: "row-delete"; atIndex: number; count: number }
	| { type: "row-reorder"; oldOrder: readonly RowId[]; newOrder: readonly RowId[] }
	/** `null` returns the column to its default width. */
	| { type: "column-resize"; col: number; width: number | null }
	/** `null` returns the row to its default height. */
	| { type: "row-resize"; rowId: RowId; height: number | null }
	/** Applied, but it is not a change to this sheet that can be described. */
	| { type: "other" };

/**
 * A single owner for a sheet's cells, formulas, row structure, sizes and undo
 * history. Pass one as `<Sheet backend={...}>` in place of `data`,
 * `formulaEngine` and `workbook`; the sheet then keeps no copy of the cells and
 * holds only view state (selection, active editor, sorting).
 *
 * Rows are physical (model) positions and columns are indexes into
 * `SheetProps.columns`. Reads must reflect a mutation as soon as it returns.
 *
 * Each mutation that returns `true` is exactly one undo step. It returns
 * `false` when it changed nothing, and throws, leaving the content unchanged,
 * when it failed.
 */
export interface SheetBackend {
	// ── Reads ────────────────────────────────────────────────────────────────
	rowCount(): number;
	/** Row identities in physical order. Return the same array until they change. */
	rowIds(): readonly RowId[];
	getRowIdAtPhysicalRow(row: number): RowId | null;
	getPhysicalRowForRowId(rowId: RowId): number | null;
	/** Editable content: the formula text (`=A1+B1`) when the cell has a formula. */
	getCellValue(row: number, col: number): CellValue;
	/** Evaluated content, as shown in the grid. */
	getDisplayValue(row: number, col: number): CellValue;
	/** Widths that override `ColumnDef.width`, by column index. */
	columnWidths(): ReadonlyMap<number, number>;
	/** Heights that override `SheetProps.rowHeight`. */
	rowHeights(): ReadonlyMap<RowId, number>;

	// ── Change tracking ──────────────────────────────────────────────────────
	// Each must read a Solid signal, so that rendering can subscribe to it.
	// The reads above, `canUndo` and `canRedo` should track what they return.
	/** Changes with any content or structure. */
	dataRevision(): number;
	/** Changes with the raw or evaluated content of one row. */
	rowRevision(rowId: RowId): number;
	/** Changes with row order, row count or sizes. */
	structuralRevision(): number;

	// ── Mutations ────────────────────────────────────────────────────────────
	setCells(writes: readonly SheetBackendCellWrite[]): boolean;
	insertRows(atIndex: number, count: number): boolean;
	deleteRows(atIndex: number, count: number): boolean;
	/** `nextOrder` is the complete new physical order. */
	reorderRows(nextOrder: readonly RowId[]): boolean;
	setColumnWidth(col: number, width: number): boolean;
	setRowHeight(rowId: RowId, height: number): boolean;

	// ── History ──────────────────────────────────────────────────────────────
	/** `null` when there is nothing to undo. */
	undo(): SheetBackendTransition | null;
	/** `null` when there is nothing to redo. */
	redo(): SheetBackendTransition | null;
	canUndo(): boolean;
	canRedo(): boolean;

	/**
	 * Formula text after copying it `rowDelta` rows down and `colDelta` columns
	 * right. Autofill uses the sheet's own A1 shifting when this is omitted.
	 */
	shiftFormula?(formula: string, rowDelta: number, colDelta: number): string;
}
