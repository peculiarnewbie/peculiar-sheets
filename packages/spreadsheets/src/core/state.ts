import { createEffect, untrack } from "solid-js";
import {
	isFormulaValue,
	type RowOperationScope,
	shiftFormulaReferencesForRowDelete,
	shiftFormulaReferencesForRowInsert,
} from "../formula/references";
import { createCommandSignal, createRevisionCounter } from "../internal/commandSignal";
import type {
	CellMutation,
	CellValue,
	CellWrite,
	ColumnDef,
	EditModeState,
	RowReorderMutation,
	Selection,
} from "../types";
import {
	autoRowId,
	type ColumnIndex,
	columnIdx,
	type PhysicalRowIndex,
	physicalRow,
	type RowId,
	rowId,
	toNumber,
	visualRow,
	type VisualRowIndex,
} from "./brands";
import { type CellRowValues, createCellRows } from "./cellRows";
import {
	appendMutationHistory,
	createHistory,
	type HistoryClock,
	type HistoryDirection,
	type HistoryPlace,
	type HistoryStack,
	canRedo as histCanRedo,
	canUndo as histCanUndo,
	redo as histRedo,
	undo as histUndo,
	moveHistoryAcross,
	nextPlace,
	placeNewest,
	pushColumnResizeHistory,
	pushRowOperationHistory,
	pushRowReorderHistory,
	pushRowResizeHistory,
	type RowMove,
	type RowOperation,
	type UndoRedoRowChange,
	type UndoResult,
} from "./history";
import { incrementReconciliationCount, measureReconciliation } from "./reconciliationDiagnostics";
import {
	allocateProvisionalRowIds,
	isProvisionalRowId,
	rowIdsEqual,
	validateRowIds,
} from "./row-identity";
import { createRowRevisions } from "./rowRevisions";
import { emptySelection, selectCell } from "./selection";

// ── Types ────────────────────────────────────────────────────────────────────

export interface SheetState {
	cells: CellValue[][];
	rowIds: RowId[];
	rowCount: number;
	colCount: number;
}

export interface UndoRedoResult {
	mutations: CellMutation[];
	rowChange?: UndoRedoRowChange;
	rowReorder?: RowReorderMutation;
	columnResize?: { columnId: string; width: number };
	rowResize?: { rowId: RowId; height: number };
}

/**
 * Applied undo/redo that can still be rolled back if formula sync fails.
 * Local state is already mutated; call `rollback()` to restore the pre-command snapshot.
 */
export interface HistoryTransitionTransaction {
	result: UndoRedoResult;
	rollback(): void;
}

export interface HostReconcileContext {
	lastHostRowCount: number;
	/**
	 * True when the host only repeats a change the workbook made. Such data
	 * keeps the undo history, which other new rows would end.
	 */
	isWorkbookChange?: () => boolean;
}

export interface SheetStore {
	// Reactive state accessors
	cells: CellValue[][];
	/** Internal render reads may use compact views or implicit blank tails. */
	getRowValues(row: PhysicalRowIndex): CellRowValues | undefined;
	getCellValue(row: PhysicalRowIndex, col: ColumnIndex): CellValue | undefined;
	/** Independent snapshot preserving each row's original logical length. */
	copyCells(): CellValue[][];
	rowCount(): number;
	colCount(): number;
	rowIds(): RowId[];
	/**
	 * Global revision bumped on any cell or structural data change.
	 * Prefer `rowRevision` / `structuralRevision` for render subscriptions.
	 */
	dataRevision(): number;
	/**
	 * Per-row revision keyed by stable {@link RowId}.
	 * Bumped only for cell writes that touch that row.
	 */
	rowRevision(rowId: RowId): number;
	/**
	 * Bumped on insert/delete/reorder/resize/snapshot/reconcile structure changes.
	 * Rendered cells should subscribe to this plus their row revision.
	 */
	structuralRevision(): number;
	selection(): Selection;
	editMode(): EditModeState | null;
	columnWidths(): Map<string, number>;
	rowHeights(): Map<RowId, number>;
	/** Snapshot whose stacks remain unchanged by later commands. */
	history(): HistoryStack;

	// Mutations
	setCell(row: PhysicalRowIndex, col: number, value: CellValue): void;
	/** Internal capability: commits only distinct bounded addresses, otherwise leaves state untouched. */
	trySetDistinctCells?(
		writes: readonly CellWrite[],
		columns: ColumnDef[],
	): CellMutation[] | undefined;
	setCellMutations?(mutations: CellMutation[]): void;
	setCells(mutations: Array<{ row: PhysicalRowIndex; col: number; value: CellValue }>): void;
	reorderRows(nextRowIds: RowId[]): void;
	setSelection(selection: Selection): void;
	setEditMode(state: EditModeState | null): void;
	setColumnWidth(columnId: string, width: number): void;
	setRowHeight(rowId: RowId, height: number): void;
	resizeGrid(rowCount: number, colCount: number): void;
	restoreSnapshot(cells: CellValue[][], rowIds: RowId[]): void;
	/** Adopt host-provided row IDs without touching cell data. */
	adoptRowIds(ids: RowId[]): void;
	/** Reconcile store to host data; used by reconciler and unit tests. */
	reconcileFromHost(
		data: CellValue[][],
		columns: ColumnDef[],
		hostRowIds?: readonly RowId[],
		context?: HostReconcileContext,
	): { didChange: boolean; lastHostRowCount: number };
	/** True when the host supplies `rowIds` (domain keys); grid inserts use provisional keys until fold. */
	hasHostRowIds(): boolean;
	insertRows(atIndex: PhysicalRowIndex, count: number): void;
	deleteRows(atIndex: PhysicalRowIndex, count: number): CellValue[][];
	getRowIdAtPhysicalRow(row: PhysicalRowIndex): RowId | null;
	getPhysicalRowForRowId(rowId: RowId): PhysicalRowIndex | null;

	// Row operation tracking (for reconciler guard)
	hasPendingRowOp(): boolean;
	clearPendingRowOp(): void;

	// History
	pushMutations(
		mutations: CellMutation[],
		selectionBefore: Selection,
		selectionAfter: Selection,
	): void;
	pushRowOperation(
		rowOp: RowOperation,
		selectionBefore: Selection,
		selectionAfter: Selection,
	): void;
	pushRowReorder(
		rowReorder: Omit<RowReorderMutation, "indexOrder" | "source">,
		selectionBefore: Selection,
		selectionAfter: Selection,
	): void;
	pushColumnResize(
		columnResize: { columnId: string; oldWidth: number; newWidth: number },
		selectionBefore: Selection,
		selectionAfter: Selection,
	): void;
	pushRowResize(
		rowResize: { rowId: RowId; oldHeight: number; newHeight: number },
		selectionBefore: Selection,
		selectionAfter: Selection,
	): void;
	undo(): UndoRedoResult | null;
	redo(): UndoRedoResult | null;
	/** Apply undo and return a rollback handle for transactional formula sync. */
	beginUndo(): HistoryTransitionTransaction | null;
	/** Apply redo and return a rollback handle for transactional formula sync. */
	beginRedo(): HistoryTransitionTransaction | null;
	canUndo(): boolean;
	canRedo(): boolean;

	// History shared with other sheets, ordered by `SheetStoreOptions.historyClock`
	/** Compare with other histories: the highest number is what undo or redo takes next. */
	nextHistoryPlace(direction: HistoryDirection): number | null;
	/** Forget entries undone before `undoneAt`. They build on something that is gone. */
	dropRedoBefore(undoneAt: number): void;
	/** Let the history follow `change`, which moved rows while newer entries exist. */
	moveHistoryAcross(direction: HistoryDirection, change: HistoryPlace, move: RowMove): void;
}

export interface SheetStoreOptions {
	/** Name formulas use for this sheet, so `Name!A1` follows its own rows. */
	formulaSheetName?: string;
	/** Orders this sheet's history among other histories. */
	historyClock?: HistoryClock;
}

// ── Factory ──────────────────────────────────────────────────────────────────

export function createSheetStore(
	initialData: CellValue[][],
	columns: ColumnDef[],
	hostRowIds?: readonly RowId[],
	options: SheetStoreOptions = {},
): SheetStore {
	const rowOperationScope: RowOperationScope =
		options.formulaSheetName === undefined ? {} : { changedSheet: options.formulaSheetName };
	const { historyClock } = options;
	const rowCount = initialData.length;
	const colCount = columns.length;

	if (hostRowIds) {
		validateRowIds(hostRowIds, rowCount);
	}

	const ownedCells = createCellRows(initialData);
	const { copyRow, logicalRowLength } = ownedCells;

	// Command data is synchronous; Solid revisions notify renderers at the next flush.
	// This also avoids a deep proxy/snapshot allocation for every virtual cell read.
	const cells = ownedCells.values;
	const setCells = ownedCells.mutate;
	const [dimensions, setDimensions] = createCommandSignal({ rowCount, colCount });

	const initialRowIds: RowId[] = hostRowIds
		? [...hostRowIds]
		: Array.from({ length: rowCount }, (_, index) => autoRowId(index));
	const [rowIds, setRowIds] = createCommandSignal<RowId[]>(initialRowIds);

	const hostProvidesRowIds = () => hostRowIds !== undefined;
	const [nextAutoRowId, setNextAutoRowId] = createCommandSignal(rowCount);
	const [nextProvisionalCounter, setNextProvisionalCounter] = createCommandSignal(0);
	const [selection, setSelection] = createCommandSignal<Selection>(
		rowCount > 0 && colCount > 0
			? selectCell({ row: visualRow(0), col: columnIdx(0) })
			: emptySelection(),
	);
	const [editMode, setEditMode] = createCommandSignal<EditModeState | null>(null);
	const [colWidths, setColWidths] = createCommandSignal<Map<string, number>>(
		new Map(columns.map((c) => [c.id, c.width ?? 120])),
	);
	const [columnIds, setColumnIds] = createCommandSignal<string[]>(
		columns.map((column) => column.id),
	);
	const [rowHeights, setRowHeights] = createCommandSignal<Map<RowId, number>>(new Map());
	let ownedHistory = createHistory();
	let historySnapshot: HistoryStack | undefined;
	const [historyRevision, bumpHistoryRevision] = createRevisionCounter();
	const [hasPendingRowOp, setHasPendingRowOp] = createCommandSignal(false);
	const [dataRevision, bumpDataRevision] = createRevisionCounter();
	const [structuralRevision, advanceStructuralRevision] = createRevisionCounter();
	const rowRevisions = createRowRevisions();

	function historyChanged(): void {
		historySnapshot = undefined;
		bumpHistoryRevision();
	}

	function historyState(): HistoryStack {
		historyRevision();
		return ownedHistory;
	}

	function setHistory(update: HistoryStack | ((previous: HistoryStack) => HistoryStack)): void {
		const next = typeof update === "function" ? update(ownedHistory) : update;
		if (next === ownedHistory) return;
		ownedHistory = next;
		historyChanged();
	}

	/** Record a history that a new entry was pushed to, or left alone. */
	function recordHistory(next: HistoryStack): void {
		if (next === ownedHistory) return;
		setHistory(next);
		placeRecordedEntry();
	}

	function placeRecordedEntry(): void {
		if (!historyClock) return;
		const recordedAt = historyClock.record();
		setHistory((previous) => ({
			...previous,
			undoStack: placeNewest(previous.undoStack, { recordedAt }),
		}));
	}

	function readHistorySnapshot(): HistoryStack {
		historyRevision();
		return (historySnapshot ??= {
			undoStack: ownedHistory.undoStack.slice(),
			redoStack: ownedHistory.redoStack.slice(),
		});
	}

	function bumpStructuralRevision() {
		incrementReconciliationCount("revision.structuralBumps");
		advanceStructuralRevision();
		bumpDataRevision();
	}

	function bumpRowRevisionsForPhysicalRows(rows: Iterable<number>) {
		const ids = rowIds();
		const unique = new Set<RowId>();
		for (const row of rows) {
			const id = ids[row];
			if (id !== undefined) unique.add(id);
		}
		if (unique.size === 0) return;
		rowRevisions.bump(unique);
		bumpDataRevision();
	}

	function forgetRowRevisions(ids: Iterable<RowId>) {
		rowRevisions.forget(ids);
	}

	function allocateNewRowIds(count: number, explicitIds?: RowId[]): RowId[] {
		if (explicitIds) {
			if (explicitIds.length !== count) {
				throw new Error(`allocateNewRowIds: expected ${count} ids, got ${explicitIds.length}`);
			}
			return [...explicitIds];
		}
		if (hostProvidesRowIds()) {
			const start = nextProvisionalCounter();
			setNextProvisionalCounter(start + count);
			return allocateProvisionalRowIds(count, start);
		}
		const startId = nextAutoRowId();
		setNextAutoRowId(startId + count);
		return Array.from({ length: count }, (_, index) => rowId(String(startId + index)));
	}

	/** Internal: splice empty rows into the cells array and update dimensions. */
	function _insertRows(atIndex: number, count: number, explicitIds?: RowId[], trackPending = true) {
		return measureReconciliation("structure.insertTotal", () => {
			incrementReconciliationCount("structure.insertCalls");
			const currentRowCount = dimensions().rowCount;
			const cc = dimensions().colCount;
			const insertAt = Math.max(0, Math.min(atIndex, currentRowCount));
			const newRowIds = allocateNewRowIds(count, explicitIds);

			measureReconciliation("structure.insertDimensions", () =>
				setDimensions({ rowCount: currentRowCount + count, colCount: cc }),
			);
			measureReconciliation("structure.insertCellStore", () =>
				setCells((draft) => {
					const newRows = Array.from(
						{ length: count },
						() => new Array(cc).fill(null) as CellValue[],
					);
					draft.splice(insertAt, 0, ...newRows);

					// Rewrite formula references: shift refs at/below insertAt by +count
					measureReconciliation("formula.insertScan", () => {
						for (let r = 0; r < draft.length; r++) {
							const row = draft[r];
							if (!row) continue;
							for (let c = 0; c < row.length; c++) {
								const v = row[c];
								if (typeof v === "string" && isFormulaValue(v)) {
									row[c] = shiftFormulaReferencesForRowInsert(
										v,
										insertAt,
										count,
										rowOperationScope,
									);
								}
							}
						}
					});
				}),
			);
			measureReconciliation("structure.insertRowIds", () =>
				setRowIds((prev) => {
					const next = [...prev];
					next.splice(insertAt, 0, ...newRowIds);
					return next;
				}),
			);
			if (trackPending) {
				setHasPendingRowOp(true);
			}
			measureReconciliation("structure.insertRevision", bumpStructuralRevision);
		});
	}

	function _deleteRows(atIndex: number, count: number, trackPending = true): CellValue[][] {
		return measureReconciliation("structure.deleteTotal", () => {
			incrementReconciliationCount("structure.deleteCalls");
			const currentRowCount = dimensions().rowCount;
			const cc = dimensions().colCount;
			const deleteAt = Math.max(0, Math.min(atIndex, currentRowCount));
			const actualCount = Math.min(count, currentRowCount - deleteAt);
			if (actualCount <= 0) return [];

			// Capture the data being removed (deep copy)
			const removedData: CellValue[][] = [];
			for (let r = deleteAt; r < deleteAt + actualCount; r++) {
				const row = ownedCells.getRow(r);
				removedData.push(row ? copyRow(row) : (new Array(cc).fill(null) as CellValue[]));
			}

			measureReconciliation("structure.deleteDimensions", () =>
				setDimensions({ rowCount: currentRowCount - actualCount, colCount: cc }),
			);
			measureReconciliation("structure.deleteCellStore", () =>
				setCells((draft) => {
					draft.splice(deleteAt, actualCount);

					// Rewrite formula references: shift refs at/below deleteAt+actualCount by -actualCount
					measureReconciliation("formula.deleteScan", () => {
						for (let r = 0; r < draft.length; r++) {
							const row = draft[r];
							if (!row) continue;
							for (let c = 0; c < row.length; c++) {
								const v = row[c];
								if (typeof v === "string" && isFormulaValue(v)) {
									row[c] = shiftFormulaReferencesForRowDelete(
										v,
										deleteAt,
										actualCount,
										rowOperationScope,
									);
								}
							}
						}
					});
				}),
			);
			measureReconciliation("structure.deleteRowIds", () =>
				setRowIds((prev) => {
					const next = [...prev];
					const removedIds = next.splice(deleteAt, actualCount);
					forgetRowRevisions(removedIds);
					return next;
				}),
			);
			if (trackPending) {
				setHasPendingRowOp(true);
			}
			measureReconciliation("structure.deleteRevision", bumpStructuralRevision);

			return removedData;
		});
	}

	/** Internal: insert rows and fill them with given data. */
	function _insertRowsWithData(atIndex: number, data: CellValue[][]) {
		_insertRows(atIndex, data.length);
		// Restore the saved cell data
		setCells((draft) => {
			for (let r = 0; r < data.length; r++) {
				const row = data[r];
				if (!row) throw new Error(`Invalid data row at index ${r}`);
				const targetRow = draft[atIndex + r];
				if (!targetRow) throw new Error(`Invalid draft target at index ${atIndex + r}`);
				for (let c = 0; c < row.length; c++) {
					targetRow[c] = row[c] ?? null;
				}
			}
		});
		// Structural revision already bumped by _insertRows.
	}

	function _restoreAllCells(snapshot: CellValue[][]) {
		ownedCells.replace(snapshot.map((row) => [...row]));
		bumpStructuralRevision();
	}

	/** Internal: apply a row operation (used during undo/redo). */
	function applyRowOp(rowOp: RowOperation) {
		if (rowOp.type === "insertRows") {
			_insertRows(rowOp.atIndex, rowOp.count);
		} else {
			_deleteRows(rowOp.atIndex, rowOp.count);
		}
	}

	function getPhysicalRowForRowId(id: RowId): PhysicalRowIndex | null {
		const index = rowIds().indexOf(id);
		return index >= 0 ? physicalRow(index) : null;
	}

	function reorderRows(nextOrder: RowId[]) {
		const currentRowIds = rowIds();
		if (nextOrder.length !== currentRowIds.length) return;

		const currentIndexByRowId = new Map<RowId, PhysicalRowIndex>();
		for (const [i, id] of currentRowIds.entries()) {
			currentIndexByRowId.set(id, physicalRow(i));
		}

		if (nextOrder.some((id) => !currentIndexByRowId.has(id))) return;

		const nextCells = nextOrder.map((id) => {
			const currentIndex = currentIndexByRowId.get(id);
			// Validate currentIndex exists (should never happen due to earlier check)
			if (currentIndex === undefined) {
				throw new Error(`Invalid row mapping for rowId: ${id}`);
			}
			const row = ownedCells.getRow(toNumber(currentIndex));
			return row ? copyRow(row) : (new Array(dimensions().colCount).fill(null) as CellValue[]);
		});

		ownedCells.replace(nextCells);
		setRowIds([...nextOrder]);
		bumpStructuralRevision();
	}

	function mapsEqual<Key, Value>(
		left: ReadonlyMap<Key, Value>,
		right: ReadonlyMap<Key, Value>,
	): boolean {
		if (left.size !== right.size) return false;
		for (const [key, value] of left) {
			if (right.get(key) !== value) return false;
		}
		return true;
	}

	function reconcileColumnWidths(nextColumns: readonly ColumnDef[]): void {
		const current = colWidths();
		const next = new Map<string, number>();
		for (const column of nextColumns) {
			next.set(column.id, current.get(column.id) ?? column.width ?? 120);
		}
		if (!mapsEqual(current, next)) {
			setColWidths(next);
		}
	}

	function pruneRowHeights(nextRowIds: readonly RowId[]): void {
		const current = rowHeights();
		if (current.size === 0) return;
		const nextRowIdSet = new Set(nextRowIds);
		const next = new Map<RowId, number>();
		for (const [id, height] of current) {
			if (nextRowIdSet.has(id)) next.set(id, height);
		}
		if (!mapsEqual(current, next)) {
			setRowHeights(next);
		}
	}

	function pruneRowRevisions(nextRowIds: readonly RowId[]): void {
		rowRevisions.retain(nextRowIds);
	}

	function materializeHostCells(
		data: readonly CellValue[][],
		colCount: number,
		nextRowIds: readonly RowId[],
	): CellValue[][] {
		return measureReconciliation("identity.bulkMaterializeCells", () => {
			const previousRows = new Map<RowId, CellValue[]>();
			// Full reorders can reuse owned rows. A shrinking replacement copies
			// only its retained data rather than indexing the larger old sheet.
			if (data.length >= cells.length) {
				const ids = rowIds();
				for (let index = 0; index < cells.length; index++) {
					const row = ownedCells.getRow(index);
					const id = ids[index];
					if (row && id !== undefined) previousRows.set(id, row);
				}
			}
			return data.map((sourceRow, index) => {
				const rowLength = Math.max(sourceRow.length, colCount);
				const id = nextRowIds[index];
				const previous = id === undefined ? undefined : previousRows.get(id);
				if (previous && logicalRowLength(previous) === rowLength) {
					let unchanged = true;
					for (let column = 0; column < rowLength; column++) {
						const previousValue = column < previous.length ? previous[column] : null;
						if (previousValue !== (sourceRow[column] ?? null)) {
							unchanged = false;
							break;
						}
					}
					if (unchanged) return previous;
				}
				const values: readonly (CellValue | undefined)[] = sourceRow;
				if (sourceRow.length >= colCount && !values.includes(undefined)) {
					return sourceRow.slice();
				}
				const row = new Array<CellValue>(rowLength);
				for (let column = 0; column < rowLength; column++) {
					row[column] = sourceRow[column] ?? null;
				}
				return row;
			});
		});
	}

	function preservesPendingRowAcknowledgement(
		previousRowIds: readonly RowId[],
		hostRowIds: readonly RowId[],
		wasPending: boolean,
	): boolean {
		if (!wasPending || previousRowIds.length !== hostRowIds.length) return false;
		const hostRowIdSet = new Set(hostRowIds);
		return previousRowIds.every((id) => isProvisionalRowId(id) || hostRowIdSet.has(id));
	}

	/**
	 * Atomically adopts authoritative host structure. This intentionally does not
	 * use user row operations: host formula text is already in its final layout.
	 */
	function replaceFromHostByRowIdentity(options: {
		data: readonly CellValue[][];
		columns: readonly ColumnDef[];
		rowIds: readonly RowId[];
		preserveHistory: boolean;
	}): void {
		measureReconciliation("identity.bulkReplace", () => {
			incrementReconciliationCount("identity.bulkReplaceCalls");
			incrementReconciliationCount("structure.deleteCalls", 0);
			incrementReconciliationCount("structure.insertCalls", 0);
			incrementReconciliationCount("formula.authoritativeHostSkips");
			const nextCells = materializeHostCells(options.data, options.columns.length, options.rowIds);

			measureReconciliation("solid.bulkStoreTransaction", () =>
				(() => {
					setDimensions({ rowCount: nextCells.length, colCount: options.columns.length });
					incrementReconciliationCount("structure.bulkCellStoreWrites");
					measureReconciliation("cell.bulkStoreWrite", () => ownedCells.replace(nextCells));
					measureReconciliation("identity.bulkRowIdAdoption", () => setRowIds([...options.rowIds]));
					setColumnIds(options.columns.map((column) => column.id));
					measureReconciliation("state.bulkCleanup", () => {
						pruneRowRevisions(options.rowIds);
						pruneRowHeights(options.rowIds);
						reconcileColumnWidths(options.columns);
						if (!options.preserveHistory) {
							setHistory(createHistory());
						}
						setHasPendingRowOp(false);
					});
					bumpStructuralRevision();
				})(),
			);
		});
	}

	function reconcileStableIdentityCells(data: readonly CellValue[][], colCount: number): boolean {
		return measureReconciliation("identity.stableCellReconcile", () => {
			const mutations: Array<{ row: PhysicalRowIndex; col: number; value: CellValue }> = [];
			measureReconciliation("identity.stableCellDiff", () => {
				for (let row = 0; row < data.length; row++) {
					const sourceRow = data[row];
					if (!sourceRow) continue;
					const columnEnd = Math.max(sourceRow.length, colCount);
					for (let column = 0; column < columnEnd; column++) {
						const externalValue = sourceRow[column] ?? null;
						const internalValue = ownedCells.readCell(row, column) ?? null;
						if (externalValue !== internalValue) {
							mutations.push({ row: physicalRow(row), col: column, value: externalValue });
						}
					}
				}
			});

			if (mutations.length === 0) return false;
			incrementReconciliationCount("identity.stableCellMutations", mutations.length);
			for (const mutation of mutations) {
				ownedCells.write(toNumber(mutation.row), mutation.col, mutation.value, colCount);
			}
			bumpRowRevisionsForPhysicalRows(mutations.map((mutation) => toNumber(mutation.row)));
			return true;
		});
	}

	interface HistorySnapshot {
		cells: CellValue[][];
		rowIds: RowId[];
		dimensions: { rowCount: number; colCount: number };
		selection: Selection;
		colWidths: Map<string, number>;
		rowHeights: Map<RowId, number>;
		history: HistoryStack;
		hasPendingRowOp: boolean;
		nextAutoRowId: number;
		nextProvisionalCounter: number;
	}

	function captureHistorySnapshot(): HistorySnapshot {
		const history = historyState();
		return {
			cells: ownedCells.copy(),
			rowIds: [...rowIds()],
			dimensions: { ...dimensions() },
			selection: selection(),
			colWidths: new Map(colWidths()),
			rowHeights: new Map(rowHeights()),
			history: {
				undoStack: [...history.undoStack],
				redoStack: [...history.redoStack],
			},
			hasPendingRowOp: hasPendingRowOp(),
			nextAutoRowId: nextAutoRowId(),
			nextProvisionalCounter: nextProvisionalCounter(),
		};
	}

	function restoreHistorySnapshot(snapshot: HistorySnapshot): void {
		setDimensions({ ...snapshot.dimensions });
		ownedCells.replace(snapshot.cells.map((row) => [...row]));
		setRowIds([...snapshot.rowIds]);
		setSelection(snapshot.selection);
		setColWidths(new Map(snapshot.colWidths));
		setRowHeights(new Map(snapshot.rowHeights));
		setHistory({
			undoStack: [...snapshot.history.undoStack],
			redoStack: [...snapshot.history.redoStack],
		});
		setHasPendingRowOp(snapshot.hasPendingRowOp);
		setNextAutoRowId(snapshot.nextAutoRowId);
		setNextProvisionalCounter(snapshot.nextProvisionalCounter);
		bumpStructuralRevision();
	}

	function toUndoRedoResult(planned: UndoResult): UndoRedoResult {
		return {
			mutations: planned.mutations,
			...(planned.rowChange !== undefined ? { rowChange: planned.rowChange } : {}),
			...(planned.rowReorder ? { rowReorder: planned.rowReorder } : {}),
			...(planned.columnResize ? { columnResize: planned.columnResize } : {}),
			...(planned.rowResize ? { rowResize: planned.rowResize } : {}),
		};
	}

	function applyHistoryPlan(planned: UndoResult, direction: HistoryDirection): UndoRedoResult {
		setHistory(planned.history);
		if (historyClock && direction === "undo") {
			const undoneAt = historyClock.next();
			setHistory((previous) => ({
				...previous,
				redoStack: placeNewest(previous.redoStack, { undoneAt }),
			}));
		}
		setSelection(planned.selection);

		if (planned.rowOp) {
			if (direction === "undo" && planned.rowOp.type === "insertRows") {
				// Undo of deleteRows → re-insert with saved data
				const originalEntry = planned.history.redoStack[planned.history.redoStack.length - 1];
				const originalRowOp =
					originalEntry?.type === "row-operation" ? originalEntry.rowOp : undefined;
				if (originalRowOp?.type === "deleteRows" && originalRowOp.removedData.length > 0) {
					_insertRowsWithData(planned.rowOp.atIndex, originalRowOp.removedData);
					if (originalRowOp.previousCells) {
						_restoreAllCells(originalRowOp.previousCells);
					}
				} else {
					applyRowOp(planned.rowOp);
				}
			} else {
				applyRowOp(planned.rowOp);
			}
		}

		if (planned.mutations.length > 0) {
			for (const m of planned.mutations) {
				const row = ownedCells.getRow(toNumber(m.address.row));
				if (row) {
					row[m.address.col] = m.newValue;
				}
			}
			bumpRowRevisionsForPhysicalRows(planned.mutations.map((m) => toNumber(m.address.row)));
		}

		if (planned.rowReorder) {
			reorderRows(planned.rowReorder.newOrder);
		}

		if (planned.columnResize) {
			const columnResize = planned.columnResize;
			setColWidths((prev) => {
				const next = new Map(prev);
				next.set(columnResize.columnId, columnResize.width);
				return next;
			});
		}

		if (planned.rowResize) {
			const rowResize = planned.rowResize;
			setRowHeights((prev) => {
				const next = new Map(prev);
				next.set(rowResize.rowId, rowResize.height);
				return next;
			});
		}

		return toUndoRedoResult(planned);
	}

	return {
		get cells() {
			return ownedCells.materialize();
		},
		getRowValues(row: PhysicalRowIndex) {
			return ownedCells.readRow(toNumber(row));
		},
		getCellValue(row: PhysicalRowIndex, col: ColumnIndex) {
			return ownedCells.readCell(toNumber(row), toNumber(col));
		},
		copyCells: ownedCells.copy,

		rowCount: () => dimensions().rowCount,
		colCount: () => dimensions().colCount,
		rowIds,
		dataRevision,
		rowRevision(id: RowId) {
			return rowRevisions.read(id);
		},
		structuralRevision,

		selection,
		editMode,
		columnWidths: colWidths,
		rowHeights,
		history: readHistorySnapshot,

		setCell(row: PhysicalRowIndex, col: number, value: CellValue) {
			ownedCells.write(toNumber(row), col, value, dimensions().colCount);
			const id = rowIds()[row];
			if (id !== undefined) {
				rowRevisions.bumpOne(id);
				bumpDataRevision();
			}
		},

		setCells(mutations: Array<{ row: PhysicalRowIndex; col: number; value: CellValue }>) {
			if (mutations.length === 0) return;
			const colCount = dimensions().colCount;
			const ids = rowIds();
			const changedIds = new Set<RowId>();
			for (const m of mutations) {
				ownedCells.write(toNumber(m.row), m.col, m.value, colCount);
				const id = ids[m.row];
				if (id !== undefined) changedIds.add(id);
			}
			if (changedIds.size === 0) return;
			rowRevisions.bump(changedIds);
			bumpDataRevision();
		},

		trySetDistinctCells(writes, columns) {
			const width = columns.length;
			const ids = rowIds();
			const seen = new Set<number>();
			// Preflight before writing: duplicate fallback must read the original model.
			for (let i = 0; i < writes.length; i++) {
				const w = writes[i];
				if (
					!w ||
					!Number.isInteger(w.row) ||
					w.row < 0 ||
					w.row >= ids.length ||
					!Number.isInteger(w.col) ||
					w.col < 0 ||
					w.col >= width ||
					!columns[w.col]
				)
					return;
				const key = w.row * width + w.col;
				if (!Number.isSafeInteger(key) || seen.has(key)) return;
				seen.add(key);
			}
			const mutations: CellMutation[] = [];
			const changedIds = new Set<RowId>();
			for (let i = 0; i < writes.length; i++) {
				const w = writes[i];
				if (!w) throw new Error("Missing checked write");
				const column = columns[w.col],
					id = ids[w.row];
				if (!column || id === undefined) throw new Error("Missing checked identity");
				const target = ownedCells.values[w.row];
				const oldValue = (target ? target[w.col] : ownedCells.readCell(w.row, w.col)) ?? null;
				if (oldValue === w.value) continue;
				mutations.push({
					address: { row: w.row as PhysicalRowIndex, col: w.col as ColumnIndex },
					viewAddress: { row: w.row as VisualRowIndex, col: w.col as ColumnIndex },
					rowId: id,
					columnId: column.id,
					oldValue,
					newValue: w.value,
					source: "external",
				});
				if (target && w.col < target.length) target[w.col] = w.value;
				else ownedCells.write(w.row, w.col, w.value, dimensions().colCount);
				changedIds.add(id);
			}
			if (mutations.length) {
				rowRevisions.bump(changedIds);
				bumpDataRevision();
				appendMutationHistory(ownedHistory, mutations, selection(), selection());
				historyChanged();
				placeRecordedEntry();
			}
			return mutations;
		},

		setCellMutations(mutations: CellMutation[]) {
			if (mutations.length === 0) return;
			const colCount = dimensions().colCount;
			const ids = rowIds();
			const changedIds = new Set<RowId>();
			for (let i = 0; i < mutations.length; i++) {
				const m = mutations[i];
				if (!m) throw new Error("Missing cell mutation");
				ownedCells.write(m.address.row, m.address.col, m.newValue, colCount);
				const id = ids[m.address.row];
				if (id !== undefined) changedIds.add(id);
			}
			if (changedIds.size === 0) return;
			rowRevisions.bump(changedIds);
			bumpDataRevision();
		},

		reorderRows,

		setSelection,
		setEditMode,

		setColumnWidth(columnId: string, width: number) {
			setColWidths((prev) => {
				const next = new Map(prev);
				next.set(columnId, width);
				return next;
			});
		},

		setRowHeight(id: RowId, height: number) {
			setRowHeights((prev) => {
				const next = new Map(prev);
				next.set(id, height);
				return next;
			});
		},

		resizeGrid(newRowCount: number, newColCount: number) {
			setDimensions({ rowCount: newRowCount, colCount: newColCount });
			setCells((draft) => {
				// Add rows if needed
				while (draft.length < newRowCount) {
					draft.push(new Array(newColCount).fill(null) as CellValue[]);
				}
				// Trim excess rows
				if (draft.length > newRowCount) {
					draft.length = newRowCount;
				}
				// Ensure each row has the right number of columns
				for (let i = 0; i < draft.length; i++) {
					const row = draft[i];
					if (!row) throw new Error(`Invalid draft row at index ${i}`);
					while (row.length < newColCount) {
						row.push(null);
					}
				}
			});
			setRowIds((prev) => {
				if (prev.length === newRowCount) return prev;

				if (prev.length > newRowCount) {
					forgetRowRevisions(prev.slice(newRowCount));
					return prev.slice(0, newRowCount);
				}

				const next = [...prev];
				const additional = newRowCount - prev.length;
				next.push(...allocateNewRowIds(additional));
				return next;
			});
			bumpStructuralRevision();
		},

		restoreSnapshot(nextCells: CellValue[][], nextRowIds: RowId[]) {
			setDimensions({ rowCount: nextCells.length, colCount: dimensions().colCount });
			ownedCells.replace(nextCells.map((row) => [...row]));
			setRowIds([...nextRowIds]);
			setHasPendingRowOp(false);
			bumpStructuralRevision();
		},

		adoptRowIds(ids: RowId[]) {
			if (ids.length !== dimensions().rowCount) {
				throw new Error(
					`adoptRowIds: length (${ids.length}) must match rowCount (${dimensions().rowCount})`,
				);
			}
			setRowIds([...ids]);
			bumpStructuralRevision();
		},

		hasHostRowIds: () => hostProvidesRowIds(),

		reconcileFromHost(
			data: CellValue[][],
			columns: ColumnDef[],
			hostRowIds?: readonly RowId[],
			context?: HostReconcileContext,
		) {
			const newRowCount = data.length;
			const newColCount = columns.length;
			let lastHostRowCount = context?.lastHostRowCount ?? newRowCount;
			let didChange = false;

			if (hostRowIds) {
				validateRowIds(hostRowIds, newRowCount);
			}

			const useIdentity = hostRowIds !== undefined;

			// ── Row-operation guard ──────────────────────────────────
			const pending = hasPendingRowOp();
			if (pending) {
				const storeRowCount = dimensions().rowCount;
				const storeColCount = dimensions().colCount;
				if (useIdentity) {
					const hostShrunk = newRowCount < lastHostRowCount;
					if (hostShrunk) {
						setHasPendingRowOp(false);
					} else if (newRowCount < storeRowCount) {
						// Host has not mirrored a grid-initiated insert yet.
						lastHostRowCount = newRowCount;
						return { didChange: false, lastHostRowCount };
					} else if (newRowCount === storeRowCount && newColCount === storeColCount) {
						const storeIds = rowIds();
						const idsMatch =
							hostRowIds !== undefined && hostRowIds.every((id, index) => id === storeIds[index]);
						setHasPendingRowOp(false);
						if (idsMatch) {
							lastHostRowCount = newRowCount;
							return { didChange: false, lastHostRowCount };
						}
					} else if (newRowCount > storeRowCount) {
						lastHostRowCount = newRowCount;
						return { didChange: false, lastHostRowCount };
					}
				} else if (newRowCount === storeRowCount && newColCount === storeColCount) {
					setHasPendingRowOp(false);
					lastHostRowCount = newRowCount;
					return { didChange: false, lastHostRowCount };
				} else if (newRowCount < lastHostRowCount) {
					setHasPendingRowOp(false);
				} else {
					lastHostRowCount = newRowCount;
					return { didChange: false, lastHostRowCount };
				}
			}

			if (useIdentity) {
				const previousRowIds = rowIds();
				const needsStructuralReplacement = measureReconciliation("identity.structuralDiff", () => {
					const nextColumnIds = columns.map((column) => column.id);
					const columnsMatch =
						nextColumnIds.length === columnIds().length &&
						nextColumnIds.every((id, index) => id === columnIds()[index]);
					return !columnsMatch || !rowIdsEqual(previousRowIds, hostRowIds);
				});

				if (needsStructuralReplacement) {
					replaceFromHostByRowIdentity({
						data,
						columns,
						rowIds: hostRowIds,
						preserveHistory:
							preservesPendingRowAcknowledgement(previousRowIds, hostRowIds, pending) ||
							(context?.isWorkbookChange?.() ?? false),
					});
					didChange = true;
				} else if (reconcileStableIdentityCells(data, newColCount)) {
					didChange = true;
				}

				lastHostRowCount = newRowCount;
				return { didChange, lastHostRowCount };
			}

			// ── Index-based reconciliation (numeric row IDs) ───────────
			if (newRowCount !== dimensions().rowCount || newColCount !== dimensions().colCount) {
				setDimensions({ rowCount: newRowCount, colCount: newColCount });
				setCells((draft) => {
					while (draft.length < newRowCount) {
						draft.push(new Array(newColCount).fill(null) as CellValue[]);
					}
					if (draft.length > newRowCount) {
						draft.length = newRowCount;
					}
					for (let i = 0; i < draft.length; i++) {
						const row = draft[i];
						if (!row) throw new Error(`Invalid draft row at index ${i}`);
						while (row.length < newColCount) {
							row.push(null);
						}
					}
				});
				setRowIds((prev) => {
					if (prev.length === newRowCount) return prev;
					if (prev.length > newRowCount) {
						forgetRowRevisions(prev.slice(newRowCount));
						return prev.slice(0, newRowCount);
					}
					const next = [...prev];
					next.push(...allocateNewRowIds(newRowCount - prev.length));
					return next;
				});
				bumpStructuralRevision();
				didChange = true;
			}

			for (const col of columns) {
				if (!colWidths().has(col.id)) {
					setColWidths((prev) => {
						const next = new Map(prev);
						next.set(col.id, col.width ?? 120);
						return next;
					});
				}
			}

			const mutations: Array<{ row: PhysicalRowIndex; col: number; value: CellValue }> = [];
			for (let r = 0; r < data.length; r++) {
				const dataRow = data[r];
				if (!dataRow) continue;
				const colEnd = Math.max(dataRow.length, newColCount);
				for (let c = 0; c < colEnd; c++) {
					const externalValue = (c < dataRow.length ? dataRow[c] : null) ?? null;
					const internalValue = ownedCells.readCell(r, c) ?? null;
					if (externalValue !== internalValue) {
						mutations.push({ row: physicalRow(r), col: c, value: externalValue });
					}
				}
			}

			if (mutations.length > 0) {
				for (const m of mutations) {
					ownedCells.write(toNumber(m.row), m.col, m.value, newColCount);
				}
				bumpRowRevisionsForPhysicalRows(mutations.map((m) => toNumber(m.row)));
				didChange = true;
			}

			lastHostRowCount = newRowCount;
			return { didChange, lastHostRowCount };
		},

		insertRows(atIndex: PhysicalRowIndex, count: number) {
			_insertRows(toNumber(atIndex), count);
		},

		deleteRows(atIndex: PhysicalRowIndex, count: number): CellValue[][] {
			return _deleteRows(toNumber(atIndex), count);
		},

		getRowIdAtPhysicalRow(row: PhysicalRowIndex): RowId | null {
			return rowIds()[toNumber(row)] ?? null;
		},

		getPhysicalRowForRowId,

		hasPendingRowOp: () => hasPendingRowOp(),
		clearPendingRowOp: () => setHasPendingRowOp(false),

		pushMutations(
			mutations: CellMutation[],
			selectionBefore: Selection,
			selectionAfter: Selection,
		) {
			if (mutations.length === 0) return;
			appendMutationHistory(ownedHistory, mutations, selectionBefore, selectionAfter);
			historyChanged();
			placeRecordedEntry();
		},

		pushRowOperation(rowOp: RowOperation, selectionBefore: Selection, selectionAfter: Selection) {
			recordHistory(pushRowOperationHistory(ownedHistory, rowOp, selectionBefore, selectionAfter));
		},

		pushRowReorder(
			rowReorder: Omit<RowReorderMutation, "indexOrder" | "source">,
			selectionBefore: Selection,
			selectionAfter: Selection,
		) {
			recordHistory(
				pushRowReorderHistory(ownedHistory, rowReorder, selectionBefore, selectionAfter),
			);
		},

		pushColumnResize(
			columnResize: { columnId: string; oldWidth: number; newWidth: number },
			selectionBefore: Selection,
			selectionAfter: Selection,
		) {
			recordHistory(
				pushColumnResizeHistory(ownedHistory, columnResize, selectionBefore, selectionAfter),
			);
		},

		pushRowResize(
			rowResize: { rowId: RowId; oldHeight: number; newHeight: number },
			selectionBefore: Selection,
			selectionAfter: Selection,
		) {
			recordHistory(pushRowResizeHistory(ownedHistory, rowResize, selectionBefore, selectionAfter));
		},

		undo(): UndoRedoResult | null {
			const planned = histUndo(historyState());
			if (!planned) return null;
			return applyHistoryPlan(planned, "undo");
		},

		redo(): UndoRedoResult | null {
			const planned = histRedo(historyState());
			if (!planned) return null;
			return applyHistoryPlan(planned, "redo");
		},

		beginUndo(): HistoryTransitionTransaction | null {
			const planned = histUndo(historyState());
			if (!planned) return null;
			const snapshot = captureHistorySnapshot();
			const result = applyHistoryPlan(planned, "undo");
			return {
				result,
				rollback: () => restoreHistorySnapshot(snapshot),
			};
		},

		beginRedo(): HistoryTransitionTransaction | null {
			const planned = histRedo(historyState());
			if (!planned) return null;
			const snapshot = captureHistorySnapshot();
			const result = applyHistoryPlan(planned, "redo");
			return {
				result,
				rollback: () => restoreHistorySnapshot(snapshot),
			};
		},

		canUndo: () => histCanUndo(historyState()),
		canRedo: () => histCanRedo(historyState()),

		nextHistoryPlace: (direction: HistoryDirection) => nextPlace(historyState(), direction),

		dropRedoBefore(undoneAt: number) {
			const redoStack = ownedHistory.redoStack.filter((entry) => (entry.undoneAt ?? 0) >= undoneAt);
			if (redoStack.length === ownedHistory.redoStack.length) return;
			setHistory({ ...ownedHistory, redoStack });
		},

		moveHistoryAcross(direction: HistoryDirection, change: HistoryPlace, move: RowMove) {
			setHistory((previous) =>
				moveHistoryAcross(previous, direction, change, move, hostProvidesRowIds()),
			);
		},
	};
}

// ── Reconciliation ───────────────────────────────────────────────────────────

/**
 * Sets up a reactive effect that reconciles external data changes into the
 * store. Host data is authoritative — overwrites internal values.
 */
export function createReconciler(
	store: SheetStore,
	getData: () => CellValue[][],
	getColumns: () => ColumnDef[],
	getRowIds?: () => readonly RowId[] | undefined,
	onExternalChange?: () => void,
	isWorkbookChange?: (data: CellValue[][]) => boolean,
): void {
	let lastHostRowCount = untrack(getData).length;

	createEffect(
		() => [getData(), getColumns(), (getRowIds ?? (() => undefined))()] as const,
		([data, columns, hostRowIds]) => {
			const result = store.reconcileFromHost(data, columns, hostRowIds, {
				lastHostRowCount,
				...(isWorkbookChange ? { isWorkbookChange: () => isWorkbookChange(data) } : {}),
			});
			lastHostRowCount = result.lastHostRowCount;

			if (result.didChange) {
				onExternalChange?.();
			}
		},
	);
}
