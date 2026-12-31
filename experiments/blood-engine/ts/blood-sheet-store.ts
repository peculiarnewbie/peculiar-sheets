import type {
	SheetBackend,
	SheetBackendCellChange,
	SheetBackendTransition,
} from "../../../packages/spreadsheets/src/core/backend";
import { type RowId, rowId } from "../../../packages/spreadsheets/src/core/brands";
import type { CellValue } from "../../../packages/spreadsheets/src/types";
import type {
	BloodChangeSet,
	BloodCommand,
	BloodRowId,
	BloodViewportCell,
	BloodViewportRow,
} from "./binary-protocol";
import type { BloodEngineWasm } from "./blood-wasm-client";
import { createBloodViewportBridge } from "./peculiar-adapter";

/** A `<Sheet backend>` whose only copy of the cells is the Blood workbook. */
export interface BloodSheetStore extends SheetBackend {
	readonly client: BloodEngineWasm;
	readonly sheetId: number;
	setCell(row: number, col: number, value: CellValue): boolean;
	/** Stop observing the client. The client itself stays usable. */
	dispose(): void;
}

/** Cells are read from WASM in blocks, so that a render does not call it per cell. */
const BLOCK_ROWS = 32;
const BLOCK_COLS = 32;
const MAX_BLOCKS = 64;
const COLUMN_KEYS = 2 ** 20;
/** Rows per read when listing the row ids and heights of the whole sheet. */
const SCAN_ROWS = 4096;
/** Both match the engine. */
const ENGINE_ROW_HEIGHT = 28;
const MAX_HISTORY_ENTRIES = 200;

function toCommand(sheet: number, row: number, col: number, value: CellValue): BloodCommand {
	if (value === null) return { type: "SetCellEmpty", sheet, row, col };
	if (typeof value === "boolean") return { type: "SetCellBool", sheet, row, col, value };
	if (typeof value === "string") return { type: "SetCellStr", sheet, row, col, value };
	if (Number.isSafeInteger(value)) return { type: "SetCellI64", sheet, row, col, value };
	if (Number.isFinite(value)) return { type: "SetCellF64", sheet, row, col, value };
	// NaN and infinities have no spreadsheet representation; keep them as text.
	return { type: "SetCellStr", sheet, row, col, value: String(value) };
}

function toCellValue(cell: BloodViewportCell): CellValue {
	return typeof cell.value === "bigint" ? Number(cell.value) : cell.value;
}

function toRowId(id: BloodRowId): RowId {
	return rowId(id.toString());
}

function toBloodRowId(id: RowId): BloodRowId | null {
	return /^[1-9]\d{0,18}$/.test(id) ? BigInt(id) : null;
}

function isRowSpan(atIndex: number, count: number): boolean {
	return Number.isInteger(atIndex) && atIndex >= 0 && Number.isInteger(count) && count > 0;
}

// ── History ──────────────────────────────────────────────────────────────────

/**
 * What one engine undo step touched. The engine holds the content; this only
 * says where to look before and after a step to describe it to the host.
 */
type HistoryEntry =
	| { type: "cells"; sheet: number; cells: readonly { row: number; col: number }[] }
	| { type: "row-insert" | "row-delete"; sheet: number; atIndex: number; count: number }
	| { type: "row-reorder"; sheet: number }
	| { type: "row-resize"; sheet: number; rowId: BloodRowId }
	| {
			type: "column-resize";
			sheet: number;
			col: number;
			oldWidth: number | null;
			newWidth: number | null;
	  }
	/** Made directly on the client. */
	| { type: "other" };

/**
 * Mirrors the engine's undo log, which it exposes only through `undo` and
 * `redo`. The log belongs to the workbook, so all stores on a client share it.
 */
function createWorkbookHistory(client: BloodEngineWasm) {
	const undoLog: HistoryEntry[] = [];
	const redoLog: HistoryEntry[] = [];
	/** The engine does not report column widths, so they are kept here. */
	const widthsBySheet = new Map<number, ReadonlyMap<number, number>>();
	let ownChange = false;

	function record(entry: HistoryEntry): void {
		undoLog.push(entry);
		if (undoLog.length > MAX_HISTORY_ENTRIES) undoLog.shift();
		redoLog.length = 0;
	}

	function clear(): void {
		undoLog.length = 0;
		redoLog.length = 0;
	}

	const unsubscribe = client.subscribe((changes) => {
		if (ownChange) {
			ownChange = false;
			return;
		}
		// A bulk load is not undoable, and an unreported change cannot be told
		// apart from one. Undoing past it could revert the wrong thing.
		if (changes.truncated) clear();
		else record({ type: "other" });
	});

	function runOwn<T>(run: () => T): T {
		ownChange = true;
		try {
			return run();
		} finally {
			ownChange = false;
		}
	}

	function columnWidths(sheet: number): ReadonlyMap<number, number> {
		return widthsBySheet.get(sheet) ?? new Map();
	}

	function setWidth(sheet: number, col: number, width: number | null): void {
		const next = new Map(columnWidths(sheet));
		if (width === null) next.delete(col);
		else next.set(col, width);
		widthsBySheet.set(sheet, next);
	}

	const logs = { undo: undoLog, redo: redoLog };

	return {
		columnWidths,
		/** Send one batch as one undo step. False when the engine changed nothing. */
		commit(commands: readonly BloodCommand[], entry: HistoryEntry): boolean {
			const before = client.getRevision();
			const changes = runOwn(() => client.applyBatch(commands));
			if (changes.revision === before) return false;
			record(entry);
			if (entry.type === "column-resize") setWidth(entry.sheet, entry.col, entry.newWidth);
			return true;
		},
		peek: (direction: "undo" | "redo") => logs[direction].at(-1),
		step(direction: "undo" | "redo"): boolean {
			const changes = runOwn(() => client[direction]());
			if (!changes) {
				// Someone used the client's own undo or redo, so the logs are wrong.
				clear();
				return false;
			}
			const entry = logs[direction].pop();
			if (!entry) return true;
			logs[direction === "undo" ? "redo" : "undo"].push(entry);
			if (entry.type === "column-resize") {
				const width = direction === "undo" ? entry.oldWidth : entry.newWidth;
				setWidth(entry.sheet, entry.col, width);
			}
			return true;
		},
		dispose: unsubscribe,
	};
}

type WorkbookHistory = ReturnType<typeof createWorkbookHistory>;

const histories = new WeakMap<BloodEngineWasm, { history: WorkbookHistory; stores: number }>();

function acquireHistory(client: BloodEngineWasm): WorkbookHistory {
	const existing = histories.get(client);
	if (existing) {
		existing.stores += 1;
		return existing.history;
	}
	const history = createWorkbookHistory(client);
	histories.set(client, { history, stores: 1 });
	return history;
}

function releaseHistory(client: BloodEngineWasm): void {
	const shared = histories.get(client);
	if (!shared) return;
	shared.stores -= 1;
	if (shared.stores > 0) return;
	shared.history.dispose();
	histories.delete(client);
}

// ── Store ────────────────────────────────────────────────────────────────────

/**
 * Drive `<Sheet backend={...}>` directly from one sheet of a Blood workbook.
 *
 * Undo covers changes made since the first store was created on the client, so
 * it does not remove the data the sheet opened with. Call this store's `undo`
 * and `redo` rather than the client's: a change set does not say which it was.
 *
 * Column widths set before, or outside of, these stores are not visible to
 * them, because the engine has no way to read widths back. The engine also
 * treats a height of 28 as "no override", so with another `rowHeight` on the
 * sheet, a row resized to exactly 28 shows that `rowHeight` instead.
 */
export function createBloodSheetStore(client: BloodEngineWasm, sheetId: number): BloodSheetStore {
	const bridge = createBloodViewportBridge(client, sheetId);
	const history = acquireHistory(client);
	let disposed = false;

	// ── Cell reads ───────────────────────────────────────────────────────────

	const blocks = new Map<number, { rows: BloodViewportRow[]; formulas: Map<string, string> }>();
	let blocksRevision: bigint | undefined;
	let totalRows = 0;
	let totalCols = 0;

	function readBlock(blockRow: number, blockCol: number) {
		const key = blockRow * COLUMN_KEYS + blockCol;
		const cached = blocks.get(key);
		if (cached) return cached;
		const startRow = blockRow * BLOCK_ROWS;
		const startCol = blockCol * BLOCK_COLS;
		const { rows } = client.readViewport(
			sheetId,
			startRow,
			Math.min(BLOCK_ROWS, totalRows - startRow),
			startCol,
			Math.min(BLOCK_COLS, totalCols - startCol),
		);
		const oldest = blocks.keys().next().value;
		if (blocks.size >= MAX_BLOCKS && oldest !== undefined) blocks.delete(oldest);
		const block = { rows, formulas: new Map<string, string>() };
		blocks.set(key, block);
		return block;
	}

	function readCell(row: number, col: number) {
		const revision = client.getRevision();
		if (revision !== blocksRevision) {
			blocks.clear();
			({ totalRows, totalCols } = client.readViewport(sheetId, 0, 0, 0, 0));
			blocksRevision = revision;
		}
		if (!(row >= 0 && row < totalRows && col >= 0 && col < totalCols)) return undefined;
		const block = readBlock(Math.floor(row / BLOCK_ROWS), Math.floor(col / BLOCK_COLS));
		const cell = block.rows[row % BLOCK_ROWS]?.cells[col % BLOCK_COLS];
		return cell ? { cell, formulas: block.formulas } : undefined;
	}

	function getDisplayValue(row: number, col: number): CellValue {
		const found = readCell(row, col);
		return found ? toCellValue(found.cell) : null;
	}

	function getCellValue(row: number, col: number): CellValue {
		const found = readCell(row, col);
		if (!found) return null;
		const { cell, formulas } = found;
		if (!cell.isFormula) return toCellValue(cell);
		const key = `${row}:${col}`;
		const cached = formulas.get(key);
		if (cached !== undefined) return cached;
		const text = client.getFormulaText(sheetId, row, col);
		if (text === undefined) return toCellValue(cell);
		formulas.set(key, text);
		return text;
	}

	// ── Row identities and heights ───────────────────────────────────────────

	let rowIds: readonly RowId[] = [];
	let rowHeights: ReadonlyMap<RowId, number> = new Map();
	let rowsCurrent = false;

	const unsubscribeRows = client.subscribe((changes: BloodChangeSet) => {
		if (changes.structuralChanged || changes.truncated) rowsCurrent = false;
	});

	function ensureRows(): void {
		if (rowsCurrent) return;
		const nextIds: RowId[] = [];
		const nextHeights = new Map<RowId, number>();
		const count = client.getSheetRowCount(sheetId);
		for (let start = 0; start < count; start += SCAN_ROWS) {
			const slice = client.readViewport(sheetId, start, Math.min(SCAN_ROWS, count - start), 0, 0);
			for (const row of slice.rows) {
				const id = toRowId(row.rowId);
				nextIds.push(id);
				if (row.height !== ENGINE_ROW_HEIGHT) nextHeights.set(id, row.height);
			}
		}
		// A resize is structural too. Keep the array, so row order stays unchanged.
		const sameOrder =
			nextIds.length === rowIds.length && nextIds.every((id, index) => id === rowIds[index]);
		if (!sameOrder) rowIds = nextIds;
		rowHeights = nextHeights;
		rowsCurrent = true;
	}

	function currentRowIds(): readonly RowId[] {
		ensureRows();
		return rowIds;
	}

	function getPhysicalRow(id: RowId): number | null {
		const bloodId = toBloodRowId(id);
		return bloodId === null ? null : (client.getPhysicalRow(sheetId, bloodId) ?? null);
	}

	function getRowHeight(id: BloodRowId): number | null {
		const row = client.getPhysicalRow(sheetId, id);
		if (row === undefined) return null;
		return client.readViewport(sheetId, row, 1, 0, 0).rows[0]?.height ?? null;
	}

	// ── Mutations ────────────────────────────────────────────────────────────

	function setCells(writes: readonly { row: number; col: number; value: CellValue }[]): boolean {
		// The last write to a cell wins, as in the sheet's own batches.
		const latest = new Map<string, { row: number; col: number; value: CellValue }>();
		for (const { row, col, value } of writes) {
			latest.set(`${row}:${col}`, { row, col, value: value === "" ? null : value });
		}
		const changed = [...latest.values()].filter(
			({ row, col, value }) => getCellValue(row, col) !== value,
		);
		if (changed.length === 0) return false;
		return history.commit(
			changed.map(({ row, col, value }) => toCommand(sheetId, row, col, value)),
			{ type: "cells", sheet: sheetId, cells: changed.map(({ row, col }) => ({ row, col })) },
		);
	}

	function step(direction: "undo" | "redo"): SheetBackendTransition | null {
		const entry = history.peek(direction);
		if (!entry) return null;
		if (entry.type === "other" || entry.sheet !== sheetId) {
			return history.step(direction) ? { type: "other" } : null;
		}

		switch (entry.type) {
			case "cells": {
				const oldValues = entry.cells.map(({ row, col }) => getCellValue(row, col));
				if (!history.step(direction)) return null;
				const changes = entry.cells.map(
					({ row, col }, index): SheetBackendCellChange => ({
						row,
						col,
						oldValue: oldValues[index] ?? null,
						newValue: getCellValue(row, col),
					}),
				);
				return { type: "cells", changes };
			}
			case "row-insert":
			case "row-delete": {
				if (!history.step(direction)) return null;
				const inserted = (entry.type === "row-insert") === (direction === "redo");
				const { atIndex, count } = entry;
				return { type: inserted ? "row-insert" : "row-delete", atIndex, count };
			}
			case "row-reorder": {
				const oldOrder = currentRowIds();
				if (!history.step(direction)) return null;
				return { type: "row-reorder", oldOrder, newOrder: currentRowIds() };
			}
			case "row-resize":
				if (!history.step(direction)) return null;
				return {
					type: "row-resize",
					rowId: toRowId(entry.rowId),
					height: getRowHeight(entry.rowId),
				};
			case "column-resize":
				if (!history.step(direction)) return null;
				return {
					type: "column-resize",
					col: entry.col,
					width: direction === "undo" ? entry.oldWidth : entry.newWidth,
				};
		}
	}

	return {
		client,
		sheetId,

		rowCount() {
			bridge.structuralRevision();
			return client.getSheetRowCount(sheetId);
		},
		rowIds() {
			bridge.structuralRevision();
			return currentRowIds();
		},
		getRowIdAtPhysicalRow(row) {
			if (!Number.isInteger(row) || row < 0) return null;
			const id = client.getRowId(sheetId, row);
			return id === undefined ? null : toRowId(id);
		},
		getPhysicalRowForRowId: getPhysicalRow,
		getCellValue,
		getDisplayValue,
		columnWidths() {
			bridge.structuralRevision();
			return history.columnWidths(sheetId);
		},
		rowHeights() {
			bridge.structuralRevision();
			ensureRows();
			return rowHeights;
		},

		dataRevision: () => Number(bridge.revision()),
		rowRevision(id) {
			const bloodId = toBloodRowId(id);
			return bloodId === null ? 0 : Number(bridge.rowRevision(bloodId));
		},
		structuralRevision: () => Number(bridge.structuralRevision()),

		setCell: (row, col, value) => setCells([{ row, col, value }]),
		setCells,
		insertRows(atIndex, count) {
			if (!isRowSpan(atIndex, count)) return false;
			// The engine appends when the position is past the end.
			const at = Math.min(atIndex, client.getSheetRowCount(sheetId));
			return history.commit([{ type: "InsertRows", sheet: sheetId, atRow: at, count }], {
				type: "row-insert",
				sheet: sheetId,
				atIndex: at,
				count,
			});
		},
		deleteRows(atIndex, count) {
			if (!isRowSpan(atIndex, count)) return false;
			const actual = Math.min(count, client.getSheetRowCount(sheetId) - atIndex);
			if (actual <= 0) return false;
			return history.commit(
				[{ type: "DeleteRows", sheet: sheetId, atRow: atIndex, count: actual }],
				{ type: "row-delete", sheet: sheetId, atIndex, count: actual },
			);
		},
		reorderRows(nextOrder) {
			const bloodIds: BloodRowId[] = [];
			for (const id of nextOrder) {
				const bloodId = toBloodRowId(id);
				if (bloodId === null) return false;
				bloodIds.push(bloodId);
			}
			// The engine ignores anything but a permutation of the current rows.
			return history.commit([{ type: "ReorderRows", sheet: sheetId, rowIds: bloodIds }], {
				type: "row-reorder",
				sheet: sheetId,
			});
		},
		setColumnWidth(col, width) {
			const oldWidth = history.columnWidths(sheetId).get(col) ?? null;
			if (oldWidth === width) return false;
			return history.commit([{ type: "SetColWidth", sheet: sheetId, col, width }], {
				type: "column-resize",
				sheet: sheetId,
				col,
				oldWidth,
				newWidth: width,
			});
		},
		setRowHeight(id, height) {
			const bloodId = toBloodRowId(id);
			if (bloodId === null) return false;
			const current = getRowHeight(bloodId);
			if (current === null || current === height) return false;
			return history.commit([{ type: "SetRowHeight", sheet: sheetId, rowId: bloodId, height }], {
				type: "row-resize",
				sheet: sheetId,
				rowId: bloodId,
			});
		},

		undo: () => step("undo"),
		redo: () => step("redo"),
		canUndo() {
			bridge.revision();
			return history.peek("undo") !== undefined;
		},
		canRedo() {
			bridge.revision();
			return history.peek("redo") !== undefined;
		},

		shiftFormula: (formula, rowDelta, colDelta) =>
			client.shiftFormulaDelta(formula, rowDelta, colDelta),

		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribeRows();
			bridge.dispose();
			releaseHistory(client);
			blocks.clear();
		},
	};
}
