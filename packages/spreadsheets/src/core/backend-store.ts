import { buildIndexOrder } from "../grid/sort";
import { createCommandSignal } from "../internal/commandSignal";
import type { CellMutation, CellValue, ColumnDef, EditModeState, Selection } from "../types";
import { DEFAULT_COL_WIDTH } from "../types";
import type { SheetBackend, SheetBackendTransition } from "./backend";
import { columnIdx, physicalRow, type RowId, visualRow } from "./brands";
import { createHistory } from "./history";
import { emptySelection, selectCell } from "./selection";
import type { SheetStore, UndoRedoResult } from "./state";

export interface BackendStoreOptions {
	columns: () => readonly ColumnDef[];
	defaultRowHeight: () => number;
}

/** Host-driven reconciliation has no meaning when the backend owns the content. */
function rejectHostContent(operation: string): never {
	throw new Error(`${operation} is not available: the sheet's backend owns its content.`);
}

/**
 * Present a {@link SheetBackend} as the store the grid renders from. Only view
 * state lives here; every content read and write goes to the backend.
 */
export function createBackendStore(
	backend: SheetBackend,
	options: BackendStoreOptions,
): SheetStore {
	const { columns, defaultRowHeight } = options;
	const [selection, setSelection] = createCommandSignal<Selection>(
		backend.rowCount() > 0 && columns().length > 0
			? selectCell({ row: visualRow(0), col: columnIdx(0) })
			: emptySelection(),
	);
	const [editMode, setEditMode] = createCommandSignal<EditModeState | null>(null);

	function readRow(row: number): CellValue[] {
		return columns().map((_, col) => backend.getCellValue(row, col));
	}

	function copyCells(): CellValue[][] {
		return Array.from({ length: backend.rowCount() }, (_, row) => readRow(row));
	}

	/** The backend keeps no selections, so history selects the cells it changed. */
	function selectChanged(mutations: readonly CellMutation[]): void {
		const [first] = mutations;
		if (!first) return;
		let { row: top, col: left } = first.address as { row: number; col: number };
		let bottom = top;
		let right = left;
		for (const { address } of mutations) {
			top = Math.min(top, address.row);
			bottom = Math.max(bottom, address.row);
			left = Math.min(left, address.col);
			right = Math.max(right, address.col);
		}
		const lastRow = backend.rowCount() - 1;
		if (lastRow < 0) {
			setSelection(emptySelection());
			return;
		}
		// Undoing writes below the last row also removes the rows they created.
		const start = { row: visualRow(Math.min(top, lastRow)), col: columnIdx(left) };
		const end = { row: visualRow(Math.min(bottom, lastRow)), col: columnIdx(right) };
		setSelection({ ranges: [{ start, end }], anchor: start, focus: end, editing: null });
	}

	function toUndoRedoResult(
		transition: SheetBackendTransition,
		source: "undo" | "redo",
	): UndoRedoResult {
		switch (transition.type) {
			case "cells": {
				const mutations: CellMutation[] = [];
				for (const { row, col, oldValue, newValue } of transition.changes) {
					const column = columns()[col];
					if (!column) continue;
					const id = backend.getRowIdAtPhysicalRow(row);
					mutations.push({
						address: { row: physicalRow(row), col: columnIdx(col) },
						...(id !== null ? { rowId: id } : {}),
						columnId: column.id,
						oldValue,
						newValue,
						source: "external",
					});
				}
				return { mutations };
			}
			case "row-insert":
				return {
					mutations: [],
					rowChange: {
						type: "insertRows",
						atIndex: physicalRow(transition.atIndex),
						count: transition.count,
					},
				};
			case "row-delete":
				return {
					mutations: [],
					rowChange: {
						type: "deleteRows",
						atIndex: physicalRow(transition.atIndex),
						count: transition.count,
					},
				};
			case "row-reorder": {
				const oldOrder = [...transition.oldOrder];
				const newOrder = [...transition.newOrder];
				return {
					mutations: [],
					rowReorder: {
						// The order is the content; the sort that produced it is view state.
						columnId: "",
						direction: null,
						oldOrder,
						newOrder,
						indexOrder: buildIndexOrder(oldOrder, newOrder),
						source,
					},
				};
			}
			case "column-resize": {
				const column = columns()[transition.col];
				if (!column) return { mutations: [] };
				const width = transition.width ?? column.width ?? DEFAULT_COL_WIDTH;
				return { mutations: [], columnResize: { columnId: column.id, width } };
			}
			case "row-resize":
				return {
					mutations: [],
					rowResize: {
						rowId: transition.rowId,
						height: transition.height ?? defaultRowHeight(),
					},
				};
			case "other":
				return { mutations: [] };
		}
	}

	function step(direction: "undo" | "redo"): UndoRedoResult | null {
		const transition = direction === "undo" ? backend.undo() : backend.redo();
		if (!transition) return null;
		const result = toUndoRedoResult(transition, direction);
		selectChanged(result.mutations);
		return result;
	}

	function beginStep(direction: "undo" | "redo") {
		const result = step(direction);
		if (!result) return null;
		return {
			result,
			rollback() {
				if (direction === "undo") backend.redo();
				else backend.undo();
			},
		};
	}

	return {
		backend,
		/** Materialized on every access. The grid never reads this for a backend. */
		get cells() {
			return copyCells();
		},
		copyCells,
		getRowValues: (row) => (row >= 0 && row < backend.rowCount() ? readRow(row) : undefined),
		getCellValue: (row, col) => backend.getCellValue(row, col),
		rowCount: () => backend.rowCount(),
		colCount: () => columns().length,
		rowIds: () => backend.rowIds() as RowId[],
		dataRevision: () => backend.dataRevision(),
		rowRevision: (id) => backend.rowRevision(id),
		structuralRevision: () => backend.structuralRevision(),
		selection,
		editMode,
		columnWidths() {
			const overrides = backend.columnWidths();
			return new Map(
				columns().map((column, index) => [
					column.id,
					overrides.get(index) ?? column.width ?? DEFAULT_COL_WIDTH,
				]),
			);
		},
		rowHeights: () => new Map(backend.rowHeights()),
		history: createHistory,

		setCell(row, col, value) {
			backend.setCells([{ row, col, value }]);
		},
		setCells(writes) {
			backend.setCells(writes);
		},
		reorderRows(nextOrder) {
			backend.reorderRows(nextOrder);
		},
		setSelection,
		setEditMode,
		setColumnWidth(columnId, width) {
			const col = columns().findIndex((column) => column.id === columnId);
			if (col >= 0) backend.setColumnWidth(col, width);
		},
		setRowHeight(id, height) {
			backend.setRowHeight(id, height);
		},
		insertRows(atIndex, count) {
			backend.insertRows(atIndex, count);
		},
		deleteRows(atIndex, count) {
			const removed: CellValue[][] = [];
			const end = Math.min(atIndex + count, backend.rowCount());
			for (let row: number = atIndex; row < end; row++) removed.push(readRow(row));
			backend.deleteRows(atIndex, count);
			return removed;
		},
		getRowIdAtPhysicalRow: (row) => backend.getRowIdAtPhysicalRow(row),
		getPhysicalRowForRowId(id) {
			const row = backend.getPhysicalRowForRowId(id);
			return row === null ? null : physicalRow(row);
		},

		resizeGrid: () => rejectHostContent("resizeGrid"),
		restoreSnapshot: () => rejectHostContent("restoreSnapshot"),
		adoptRowIds: () => rejectHostContent("adoptRowIds"),
		reconcileFromHost: () => rejectHostContent("reconcileFromHost"),
		hasHostRowIds: () => false,
		hasPendingRowOp: () => false,
		clearPendingRowOp() {},

		// The backend records history as part of each mutation.
		pushMutations() {},
		pushRowOperation() {},
		pushRowReorder() {},
		pushColumnResize() {},
		pushRowResize() {},

		undo: () => step("undo"),
		redo: () => step("redo"),
		beginUndo: () => beginStep("undo"),
		beginRedo: () => beginStep("redo"),
		canUndo: () => backend.canUndo(),
		canRedo: () => backend.canRedo(),
	};
}
