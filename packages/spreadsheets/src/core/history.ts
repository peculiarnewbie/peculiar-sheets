import type { CellMutation, CellValue, RowReorderMutation, Selection } from "../types";
import { physicalRow, type RowId, toNumber, visualRow } from "./brands";
import { buildIndexOrder } from "./indexOrder";
import { selectCell } from "./selection";

// ── Row Operation Types ─────────────────────────────────────────────────────

export type RowOperation =
	| { type: "insertRows"; atIndex: number; count: number }
	| {
			type: "deleteRows";
			atIndex: number;
			count: number;
			removedData: CellValue[][];
			previousCells?: CellValue[][];
	  };

interface StoredRowReorder {
	columnId: string;
	direction: RowReorderMutation["direction"];
	oldOrder: RowId[];
	newOrder: RowId[];
}

interface StoredColumnResize {
	columnId: string;
	oldWidth: number;
	newWidth: number;
}

interface StoredRowResize {
	rowId: RowId;
	oldHeight: number;
	newHeight: number;
}

// ── Types ────────────────────────────────────────────────────────────────────

export type HistoryDirection = "undo" | "redo";

/**
 * Orders the entries of several histories. Undo takes the entry recorded last
 * and redo the one undone last, whichever history holds it.
 */
export interface HistoryClock {
	/** Number for an entry that is being undone. */
	next(): number;
	/** Number for a new entry, which ends every redo it does not follow. */
	record(): number;
}

/** When an entry was recorded and, while it waits for a redo, undone. */
export interface HistoryPlace {
	recordedAt: number;
	undoneAt: number;
}

/** How cells of one sheet move when rows change somewhere in the workbook. */
export interface RowMove {
	/** New index of a row, or null when the row is gone. */
	row(row: number): number | null;
	/** Value of a cell at `row` once its references follow. */
	value(value: CellValue, row: number): CellValue;
}

export type HistoryEntry = HistoryChange &
	Partial<HistoryPlace> & {
		/** What this entry was before rows changed underneath it. */
		movedFrom?: { change: HistoryPlace["recordedAt"]; entry: HistoryEntry };
	};

type HistoryChange =
	| {
			type: "cell-mutations";
			forward: CellMutation[];
			selectionBefore: Selection;
			selectionAfter: Selection;
	  }
	| {
			type: "row-operation";
			rowOp: RowOperation;
			selectionBefore: Selection;
			selectionAfter: Selection;
	  }
	| {
			type: "row-reorder";
			rowReorder: StoredRowReorder;
			selectionBefore: Selection;
			selectionAfter: Selection;
	  }
	| {
			type: "column-resize";
			columnResize: StoredColumnResize;
			selectionBefore: Selection;
			selectionAfter: Selection;
	  }
	| {
			type: "row-resize";
			rowResize: StoredRowResize;
			selectionBefore: Selection;
			selectionAfter: Selection;
	  };

export interface HistoryStack {
	undoStack: HistoryEntry[];
	redoStack: HistoryEntry[];
}

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_HISTORY = 200;

// ── Factory ──────────────────────────────────────────────────────────────────

export function createHistory(): HistoryStack {
	return { undoStack: [], redoStack: [] };
}

// ── Push ─────────────────────────────────────────────────────────────────────

function pushEntry(history: HistoryStack, entry: HistoryEntry): HistoryStack {
	const undoStack = history.undoStack.slice(
		Math.max(0, history.undoStack.length - MAX_HISTORY + 1),
	);
	undoStack.push(entry);
	return { undoStack, redoStack: [] };
}

function invertCellMutation(m: CellMutation): CellMutation {
	// Grid edits normally carry both identities. Construct that shape directly
	// instead of allocating temporary objects for optional-property spreads.
	if (m.viewAddress && m.rowId !== undefined) {
		return {
			address: m.address,
			viewAddress: m.viewAddress,
			rowId: m.rowId,
			columnId: m.columnId,
			oldValue: m.newValue,
			newValue: m.oldValue,
			source: m.source,
		};
	}
	return {
		address: m.address,
		...(m.viewAddress ? { viewAddress: m.viewAddress } : {}),
		...(m.rowId !== undefined ? { rowId: m.rowId } : {}),
		columnId: m.columnId,
		oldValue: m.newValue,
		newValue: m.oldValue,
		source: m.source,
	};
}

function mutationHistoryEntry(
	forward: CellMutation[],
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryEntry {
	return {
		type: "cell-mutations",
		forward,
		selectionBefore,
		selectionAfter,
	};
}

export function pushMutationHistory(
	history: HistoryStack,
	forward: CellMutation[],
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryStack {
	if (forward.length === 0) return history;
	return pushEntry(history, mutationHistoryEntry(forward, selectionBefore, selectionAfter));
}

/** Append only to store-owned stacks; readers receive separate snapshots. */
export function appendMutationHistory(
	history: HistoryStack,
	forward: CellMutation[],
	selectionBefore: Selection,
	selectionAfter: Selection,
): void {
	if (forward.length === 0) return;
	history.undoStack.push(mutationHistoryEntry(forward, selectionBefore, selectionAfter));
	while (history.undoStack.length > MAX_HISTORY) history.undoStack.shift();
	history.redoStack.length = 0;
}

export function pushRowOperationHistory(
	history: HistoryStack,
	rowOp: RowOperation,
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryStack {
	return pushEntry(history, {
		type: "row-operation",
		rowOp,
		selectionBefore,
		selectionAfter,
	});
}

export function pushRowReorderHistory(
	history: HistoryStack,
	rowReorder: Omit<RowReorderMutation, "indexOrder" | "source">,
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryStack {
	return pushEntry(history, {
		type: "row-reorder",
		rowReorder: {
			columnId: rowReorder.columnId,
			direction: rowReorder.direction,
			oldOrder: [...rowReorder.oldOrder],
			newOrder: [...rowReorder.newOrder],
		},
		selectionBefore,
		selectionAfter,
	});
}

export function pushColumnResizeHistory(
	history: HistoryStack,
	columnResize: StoredColumnResize,
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryStack {
	if (columnResize.oldWidth === columnResize.newWidth) return history;

	return pushEntry(history, {
		type: "column-resize",
		columnResize: { ...columnResize },
		selectionBefore,
		selectionAfter,
	});
}

export function pushRowResizeHistory(
	history: HistoryStack,
	rowResize: StoredRowResize,
	selectionBefore: Selection,
	selectionAfter: Selection,
): HistoryStack {
	if (rowResize.oldHeight === rowResize.newHeight) return history;

	return pushEntry(history, {
		type: "row-resize",
		rowResize: { ...rowResize },
		selectionBefore,
		selectionAfter,
	});
}

// ── Undo / Redo ──────────────────────────────────────────────────────────────

/** Info about what structural row change was performed during undo/redo. */
export interface UndoRedoRowChange {
	type: "insertRows" | "deleteRows";
	atIndex: number;
	count: number;
}

export interface UndoResult {
	history: HistoryStack;
	mutations: CellMutation[];
	selection: Selection;
	rowOp?: RowOperation;
	rowChange?: UndoRedoRowChange;
	rowReorder?: RowReorderMutation;
	columnResize?: { columnId: string; width: number };
	rowResize?: { rowId: RowId; height: number };
}

function materializeRowReorder(
	rowReorder: StoredRowReorder,
	source: RowReorderMutation["source"],
): RowReorderMutation {
	return {
		columnId: rowReorder.columnId,
		direction: rowReorder.direction,
		oldOrder: [...rowReorder.oldOrder],
		newOrder: [...rowReorder.newOrder],
		indexOrder: buildIndexOrder(rowReorder.oldOrder, rowReorder.newOrder),
		source,
	};
}

export function undo(history: HistoryStack): UndoResult | null {
	if (history.undoStack.length === 0) return null;

	const entry = history.undoStack[history.undoStack.length - 1]!;

	const nextHistory: HistoryStack = {
		undoStack: history.undoStack.slice(0, -1),
		redoStack: [...history.redoStack, entry],
	};

	switch (entry.type) {
		case "cell-mutations":
			return {
				history: nextHistory,
				mutations: entry.forward.map(invertCellMutation),
				selection: entry.selectionBefore,
			};

		case "row-operation": {
			let inverseRowOp: RowOperation | undefined;
			let rowChange: UndoRedoRowChange | undefined;
			if (entry.rowOp.type === "insertRows") {
				inverseRowOp = {
					type: "deleteRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
					removedData: [],
				};
				rowChange = {
					type: "deleteRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
				};
			} else {
				inverseRowOp = {
					type: "insertRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
				};
				rowChange = {
					type: "insertRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
				};
			}

			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionBefore,
				rowOp: inverseRowOp,
				rowChange,
			};
		}

		case "row-reorder":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionBefore,
				rowReorder: materializeRowReorder(
					{
						columnId: entry.rowReorder.columnId,
						direction: entry.rowReorder.direction,
						oldOrder: entry.rowReorder.newOrder,
						newOrder: entry.rowReorder.oldOrder,
					},
					"undo",
				),
			};

		case "column-resize":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionBefore,
				columnResize: {
					columnId: entry.columnResize.columnId,
					width: entry.columnResize.oldWidth,
				},
			};

		case "row-resize":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionBefore,
				rowResize: {
					rowId: entry.rowResize.rowId,
					height: entry.rowResize.oldHeight,
				},
			};
	}
}

export function redo(history: HistoryStack): UndoResult | null {
	if (history.redoStack.length === 0) return null;

	const entry = history.redoStack[history.redoStack.length - 1]!;

	const nextHistory: HistoryStack = {
		undoStack: [...history.undoStack, entry],
		redoStack: history.redoStack.slice(0, -1),
	};

	switch (entry.type) {
		case "cell-mutations":
			return {
				history: nextHistory,
				mutations: entry.forward,
				selection: entry.selectionAfter,
			};

		case "row-operation": {
			let rowChange: UndoRedoRowChange | undefined;
			if (entry.rowOp.type === "insertRows") {
				rowChange = {
					type: "insertRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
				};
			} else {
				rowChange = {
					type: "deleteRows",
					atIndex: entry.rowOp.atIndex,
					count: entry.rowOp.count,
				};
			}

			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionAfter,
				rowOp: entry.rowOp,
				rowChange,
			};
		}

		case "row-reorder":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionAfter,
				rowReorder: materializeRowReorder(entry.rowReorder, "redo"),
			};

		case "column-resize":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionAfter,
				columnResize: {
					columnId: entry.columnResize.columnId,
					width: entry.columnResize.newWidth,
				},
			};

		case "row-resize":
			return {
				history: nextHistory,
				mutations: [],
				selection: entry.selectionAfter,
				rowResize: {
					rowId: entry.rowResize.rowId,
					height: entry.rowResize.newHeight,
				},
			};
	}
}

// ── Shared history ───────────────────────────────────────────────────────────

/** Number that decides whether undo or redo takes its entry from this history. */
export function nextPlace(history: HistoryStack, direction: HistoryDirection): number | null {
	return direction === "undo"
		? (history.undoStack.at(-1)?.recordedAt ?? null)
		: (history.redoStack.at(-1)?.undoneAt ?? null);
}

export function placeNewest(
	entries: readonly HistoryEntry[],
	place: Partial<HistoryPlace>,
): HistoryEntry[] {
	return entries.map((entry, index) =>
		index === entries.length - 1 ? { ...entry, ...place } : entry,
	);
}

function moveMutation(
	mutation: CellMutation,
	move: RowMove,
	keepsRowIds: boolean,
): CellMutation | null {
	const from = toNumber(mutation.address.row);
	const to = move.row(from);
	if (to === null) return null;
	const moved = {
		...mutation,
		oldValue: move.value(mutation.oldValue, from),
		newValue: move.value(mutation.newValue, from),
	};
	if (to === from) return moved;
	const { viewAddress: _viewAddress, rowId, ...rest } = moved;
	return {
		...rest,
		...(keepsRowIds && rowId !== undefined ? { rowId } : {}),
		address: { ...mutation.address, row: physicalRow(to) },
	};
}

/** An entry after rows changed, or null when every cell it edits is gone. */
function moveEntry(
	entry: HistoryEntry,
	change: number,
	move: RowMove,
	keepsRowIds: boolean,
): HistoryEntry | null {
	if (entry.type !== "cell-mutations") return entry;
	if (entry.movedFrom?.change === change) {
		// Going back restores what moving may have cost, such as a deleted reference.
		const { undoneAt } = entry;
		return { ...entry.movedFrom.entry, ...(undoneAt === undefined ? {} : { undoneAt }) };
	}
	const forward = entry.forward.flatMap(
		(mutation) => moveMutation(mutation, move, keepsRowIds) ?? [],
	);
	const [first] = forward;
	if (!first) return null;
	const next = { ...entry, forward, movedFrom: { change, entry } };
	const staysInPlace =
		forward.length === entry.forward.length &&
		forward.every((mutation, index) => mutation.address.row === entry.forward[index]?.address.row);
	if (staysInPlace) return next;
	const selection = selectCell({
		row: visualRow(toNumber(first.address.row)),
		col: first.address.col,
	});
	return { ...next, selectionBefore: selection, selectionAfter: selection };
}

/**
 * Keep a sheet's history usable when `change`, a change of rows, is undone or
 * redone out of turn. Edits recorded after it, and edits undone after it was
 * undone, will be stepped through with the rows as they are from now on.
 */
export function moveHistoryAcross(
	history: HistoryStack,
	direction: HistoryDirection,
	change: HistoryPlace,
	move: RowMove,
	keepsRowIds: boolean,
): HistoryStack {
	const moveNewer = (entries: HistoryEntry[], isNewer: (entry: HistoryEntry) => boolean) =>
		entries.some(isNewer)
			? entries.flatMap((entry) =>
					isNewer(entry) ? (moveEntry(entry, change.recordedAt, move, keepsRowIds) ?? []) : entry,
				)
			: entries;
	const undoStack = moveNewer(
		history.undoStack,
		(entry) => (entry.recordedAt ?? 0) > change.recordedAt,
	);
	const redoStack =
		direction === "redo"
			? moveNewer(history.redoStack, (entry) => (entry.undoneAt ?? 0) > change.undoneAt)
			: history.redoStack;
	if (undoStack === history.undoStack && redoStack === history.redoStack) return history;
	return { undoStack, redoStack };
}

export function canUndo(history: HistoryStack): boolean {
	return history.undoStack.length > 0;
}

export function canRedo(history: HistoryStack): boolean {
	return history.redoStack.length > 0;
}
