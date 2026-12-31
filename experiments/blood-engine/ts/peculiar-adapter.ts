import { createSignal, getObserver, type Signal } from "solid-js";
import type { CellValue } from "../../../packages/spreadsheets/src/types";
import type {
	FormulaEngine,
	FormulaEngineAddress,
} from "../../../packages/spreadsheets/src/workbook/formula-engine";
import type {
	BloodChangeSet,
	BloodCommand,
	BloodRowId,
	BloodViewportCell,
	BloodViewportSlice,
} from "./binary-protocol";
import type { BloodEngineWasm } from "./blood-wasm-client";

// ── FormulaEngine adapter ────────────────────────────────────────────────────

export interface BloodFormulaEngine extends FormulaEngine {
	readonly engine: "blood";
	readonly client: BloodEngineWasm;
	dispose(): void;
}

export interface CreateBloodFormulaEngineOptions {
	/** Dispose the WASM client together with the adapter. */
	owned?: boolean;
}

interface SheetDimensions {
	rows: number;
	cols: number;
}

/** State of the outermost open transaction. */
interface TransactionState {
	commands: BloodCommand[];
	/** Physical row counts as they will be once `commands` are applied. */
	rowCounts: Map<number, number>;
	touchedSheets: Set<number>;
	/** Sheets whose row identities or order `commands` will change. */
	restructuredSheets: Set<number>;
	changed: boolean;
	/** The dirty addresses no longer describe everything that changed. */
	changesUnknown: boolean;
	addresses: Map<string, FormulaEngineAddress>;
}

/** Rows per viewport read when scanning a whole sheet. */
const SCAN_ROWS = 4096;

function columnName(index: number): string {
	let value = index + 1;
	let output = "";
	while (value > 0) {
		value -= 1;
		output = String.fromCharCode(65 + (value % 26)) + output;
		value = Math.floor(value / 26);
	}
	return output;
}

function addressToA1(address: FormulaEngineAddress): string {
	return `${columnName(address.col)}${address.row + 1}`;
}

function quoteSheetName(name: string): string {
	return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replaceAll("'", "''")}'`;
}

function isPermutation(indexOrder: readonly number[]): boolean {
	return (
		new Set(indexOrder).size === indexOrder.length &&
		indexOrder.every(
			(value) => Number.isInteger(value) && value >= 0 && value < indexOrder.length,
		)
	);
}

function isRowSpan(atIndex: number, count: number): boolean {
	return Number.isInteger(atIndex) && atIndex >= 0 && Number.isInteger(count) && count > 0;
}

function isBlank(value: CellValue | undefined): boolean {
	return value === null || value === undefined || value === "";
}

function toCommand(sheet: number, row: number, col: number, value: CellValue): BloodCommand {
	if (value === null || value === "") return { type: "SetCellEmpty", sheet, row, col };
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

/**
 * Drive Blood through the existing `FormulaEngine` contract.
 *
 * Mutations are queued as binary commands, and the outermost `transaction`
 * sends them in one `applyBatch`. A read inside a transaction sends the queue
 * early when the answer depends on it; listeners still run once, at the end.
 *
 * As with the other adapters, Peculiar Sheets owns undo history, so this never
 * calls the engine's undo. It does observe undo and edits made by other users
 * of the same client.
 */
export function createBloodFormulaEngine(
	wasmClient: BloodEngineWasm,
	options: CreateBloodFormulaEngineOptions = {},
): BloodFormulaEngine {
	/**
	 * Logical sheet sizes. `replaceSheet` may shrink a sheet, but deleting the
	 * surplus engine rows would turn references to them into #REF!. They are
	 * blanked instead, and hidden by these dimensions. Every sheet has at least
	 * `rows` physical rows.
	 */
	const dimensions = new Map<number, SheetDimensions>();
	const listeners = new Set<(changes?: readonly FormulaEngineAddress[]) => void>();
	let transactionDepth = 0;
	let state = newTransactionState();
	let expectingOwnChange = false;
	let disposed = false;

	function newTransactionState(): TransactionState {
		return {
			commands: [],
			rowCounts: new Map(),
			touchedSheets: new Set(),
			restructuredSheets: new Set(),
			changed: false,
			changesUnknown: false,
			addresses: new Map(),
		};
	}

	function assertActive(): void {
		if (disposed) throw new Error("Blood formula engine has been disposed.");
	}

	function emit(changes?: readonly FormulaEngineAddress[]): void {
		for (const listener of [...listeners]) listener(changes);
	}

	function toAddresses(changes: BloodChangeSet): FormulaEngineAddress[] {
		return changes.dirtyCells.map(({ sheet, row, col }) => ({ sheet, row, col }));
	}

	const unsubscribeClient = wasmClient.subscribe((changes) => {
		if (expectingOwnChange) {
			expectingOwnChange = false;
			if (changes.truncated) state.changesUnknown = true;
			for (const address of toAddresses(changes)) {
				state.addresses.set(`${address.sheet}:${address.row}:${address.col}`, address);
			}
			return;
		}

		// Someone else changed the workbook.
		if (changes.structuralChanged || changes.truncated) {
			dimensions.clear();
			emit();
			return;
		}
		for (const { sheet, row, col } of changes.dirtyCells) {
			const size = dimensions.get(sheet);
			if (size) widen(size, row + 1, col + 1);
		}
		emit(toAddresses(changes));
	});

	function widen(size: SheetDimensions, rows: number, cols: number): void {
		size.rows = Math.max(size.rows, rows);
		size.cols = Math.max(size.cols, cols);
	}

	function findDimensions(sheetId: number): SheetDimensions | undefined {
		const known = dimensions.get(sheetId);
		if (known) return known;
		if (wasmClient.findSheetName(sheetId) === undefined) return undefined;
		const { totalRows, totalCols } = wasmClient.readViewport(sheetId, 0, 0, 0, 0);
		const size = { rows: totalRows, cols: totalCols };
		dimensions.set(sheetId, size);
		return size;
	}

	function getDimensions(sheetId: number): SheetDimensions {
		const size = findDimensions(sheetId);
		if (!size) throw new Error(`Blood sheet ${sheetId} does not exist.`);
		return size;
	}

	/** Physical rows once the queued commands have been applied. */
	function pendingRowCount(sheetId: number): number {
		return state.rowCounts.get(sheetId) ?? wasmClient.getSheetRowCount(sheetId);
	}

	function flush(): void {
		const { commands, restructuredSheets } = state;
		if (commands.length === 0) return;
		// Dirty addresses are positions, so they cannot express moved rows.
		if (restructuredSheets.size > 0) state.changesUnknown = true;
		state.changed = true;
		state.commands = [];
		state.rowCounts = new Map();
		state.touchedSheets = new Set();
		state.restructuredSheets = new Set();
		expectingOwnChange = true;
		try {
			wasmClient.applyBatch(commands);
		} catch (cause) {
			// The logical sizes already assumed success; read them again next time.
			dimensions.clear();
			throw cause;
		} finally {
			expectingOwnChange = false;
		}
	}

	function commit(): void {
		try {
			flush();
		} finally {
			const { changed, changesUnknown, addresses } = state;
			state = newTransactionState();
			if (changed) emit(changesUnknown ? undefined : [...addresses.values()]);
		}
	}

	function transaction<T>(callback: () => T): T {
		assertActive();
		transactionDepth += 1;
		try {
			return callback();
		} finally {
			// Like the other adapters, a throwing callback keeps its earlier writes.
			transactionDepth -= 1;
			if (transactionDepth === 0) commit();
		}
	}

	function queueCell(sheet: number, row: number, col: number, value: CellValue): void {
		const rows = pendingRowCount(sheet);
		state.commands.push(toCommand(sheet, row, col, value));
		state.touchedSheets.add(sheet);
		if (row >= rows) state.rowCounts.set(sheet, row + 1);
	}

	/** Blank rows are created by writing an empty cell into the last one. */
	function ensurePhysicalRows(sheet: number, rows: number): void {
		if (rows > pendingRowCount(sheet)) queueCell(sheet, rows - 1, 0, null);
	}

	/** Visit every stored cell inside the sheet's logical bounds. */
	function scanSheet(
		sheetId: number,
		size: SheetDimensions,
		visit: (row: number, cell: BloodViewportCell) => void,
	): void {
		if (size.cols === 0) return;
		for (let start = 0; start < size.rows; start += SCAN_ROWS) {
			const count = Math.min(SCAN_ROWS, size.rows - start);
			const slice = wasmClient.readViewport(sheetId, start, count, 0, size.cols);
			for (const row of slice.rows) {
				for (const cell of row.cells) {
					if (cell.kind !== "empty" || cell.isFormula) visit(row.row, cell);
				}
			}
		}
	}

	function canInsertRows(sheetId: number, atIndex: number, count: number): boolean {
		return isRowSpan(atIndex, count) && findDimensions(sheetId) !== undefined;
	}

	function canDeleteRows(sheetId: number, atIndex: number, count: number): boolean {
		const size = findDimensions(sheetId);
		return size !== undefined && isRowSpan(atIndex, count) && atIndex + count <= size.rows;
	}

	function canReorderRows(sheetId: number, indexOrder: number[]): boolean {
		return findDimensions(sheetId)?.rows === indexOrder.length && isPermutation(indexOrder);
	}

	return {
		engine: "blood",
		client: wasmClient,
		createSheet(name) {
			return transaction(() => {
				const sheet = wasmClient.createSheet(name);
				dimensions.set(sheet.id, { rows: 0, cols: 0 });
				state.changed = true;
				state.changesUnknown = true;
				return sheet;
			});
		},
		findSheetId: (name) => wasmClient.findSheetId(name),
		findSheetName: (sheetId) => wasmClient.findSheetName(sheetId),
		formatRange(range, contextSheetId) {
			const targetName = wasmClient.findSheetName(range.start.sheet);
			if (targetName === undefined || range.start.sheet !== range.end.sheet) return undefined;
			const prefix = range.start.sheet === contextSheetId ? "" : `${quoteSheetName(targetName)}!`;
			return `${prefix}${addressToA1(range.start)}:${addressToA1(range.end)}`;
		},
		replaceSheet(sheetId, values) {
			transaction(() => {
				const previous = getDimensions(sheetId);
				// The scan below must see this sheet's queued writes.
				if (state.touchedSheets.has(sheetId)) flush();
				scanSheet(sheetId, previous, (row, cell) => {
					if (isBlank(values[row]?.[cell.col])) queueCell(sheetId, row, cell.col, null);
				});

				let cols = 0;
				for (const [row, rowValues] of values.entries()) {
					cols = Math.max(cols, rowValues.length);
					for (const [col, value] of rowValues.entries()) {
						if (!isBlank(value)) queueCell(sheetId, row, col, value);
					}
				}
				ensurePhysicalRows(sheetId, values.length);
				dimensions.set(sheetId, { rows: values.length, cols });
			});
		},
		serializeSheet(sheetId) {
			assertActive();
			flush();
			const size = getDimensions(sheetId);
			const output = Array.from({ length: size.rows }, () =>
				Array.from({ length: size.cols }, (): CellValue => null),
			);
			scanSheet(sheetId, size, (row, cell) => {
				const outputRow = output[row];
				if (!outputRow) return;
				const formula = cell.isFormula
					? wasmClient.getFormulaText(sheetId, row, cell.col)
					: undefined;
				outputRow[cell.col] = formula ?? toCellValue(cell);
			});
			return output;
		},
		setCell({ sheet, row, col }, value) {
			transaction(() => {
				const size = getDimensions(sheet);
				queueCell(sheet, row, col, value);
				widen(size, row + 1, col + 1);
			});
		},
		getCellValue({ sheet, row, col }) {
			assertActive();
			// Any queued write may feed a formula here, so send them all first.
			flush();
			const cell = wasmClient.readViewport(sheet, row, 1, col, 1).rows[0]?.cells[0];
			return cell ? toCellValue(cell) : null;
		},
		insertRows(sheetId, atIndex, count) {
			transaction(() => {
				if (!canInsertRows(sheetId, atIndex, count)) {
					throw new Error("Invalid Blood row insertion.");
				}
				const size = getDimensions(sheetId);
				// The engine clamps insertions past the end, which would lose the gap.
				ensurePhysicalRows(sheetId, atIndex);
				const rows = pendingRowCount(sheetId);
				state.commands.push({ type: "InsertRows", sheet: sheetId, atRow: atIndex, count });
				state.rowCounts.set(sheetId, rows + count);
				state.touchedSheets.add(sheetId);
				state.restructuredSheets.add(sheetId);
				size.rows = Math.max(size.rows, atIndex) + count;
			});
		},
		canInsertRows,
		deleteRows(sheetId, atIndex, count) {
			transaction(() => {
				if (!canDeleteRows(sheetId, atIndex, count)) {
					throw new Error("Invalid Blood row deletion.");
				}
				const size = getDimensions(sheetId);
				const rows = pendingRowCount(sheetId);
				state.commands.push({ type: "DeleteRows", sheet: sheetId, atRow: atIndex, count });
				state.rowCounts.set(sheetId, rows - count);
				state.touchedSheets.add(sheetId);
				state.restructuredSheets.add(sheetId);
				size.rows -= count;
			});
		},
		canDeleteRows,
		reorderRows(sheetId, indexOrder) {
			transaction(() => {
				if (!canReorderRows(sheetId, indexOrder)) {
					throw new Error("Invalid Blood row order.");
				}
				// Rows created or moved by queued commands have no readable id yet.
				if (
					state.restructuredSheets.has(sheetId) ||
					pendingRowCount(sheetId) !== wasmClient.getSheetRowCount(sheetId)
				) {
					flush();
				}
				const rowIdAt = (row: number): BloodRowId => {
					const rowId = wasmClient.getRowId(sheetId, row);
					if (rowId === undefined) throw new Error(`Blood row ${row} has no id.`);
					return rowId;
				};
				const rowIds = indexOrder.map(rowIdAt);
				// Physical rows hidden by a shrinking replaceSheet stay at the end.
				for (let row = rowIds.length; row < pendingRowCount(sheetId); row += 1) {
					rowIds.push(rowIdAt(row));
				}
				state.commands.push({ type: "ReorderRows", sheet: sheetId, rowIds });
				state.touchedSheets.add(sheetId);
				state.restructuredSheets.add(sheetId);
			});
		},
		canReorderRows,
		transaction,
		subscribe(listener) {
			assertActive();
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribeClient();
			listeners.clear();
			if (options.owned === true) wasmClient.dispose();
		},
	};
}

// ── SolidJS viewport bridge ──────────────────────────────────────────────────

export interface BloodViewportBridge {
	readonly client: BloodEngineWasm;
	readonly sheetId: number;
	/** Tracks every workbook change. */
	revision(): bigint;
	/** Tracks row order, row count, row heights and column widths, but not cell edits. */
	structuralRevision(): bigint;
	/** Tracks one row's cell contents, wherever the row moves. */
	rowRevision(rowId: BloodRowId): bigint;
	/** Read a slice, tracking the sheet structure and only the rows returned. */
	readViewport(
		startRow: number,
		rowCount: number,
		startCol: number,
		colCount: number,
	): BloodViewportSlice;
	applyBatch(commands: readonly BloodCommand[]): BloodChangeSet;
	undo(): BloodChangeSet | undefined;
	redo(): BloodChangeSet | undefined;
	/** Stop observing the client. The client itself stays usable. */
	dispose(): void;
}

/**
 * Reactive view of one sheet with the engine as the only copy of the data: no
 * `SheetStore` matrix, and no `replaceSheet` or `serializeSheet`.
 *
 * Signals hold the engine revision that last changed them. They exist only for
 * rows something is observing, so scrolling does not accumulate them.
 *
 * Solid 2 has no `batch`: writes are always batched until the next microtask.
 * Call Solid's `flush()` to run effects synchronously.
 */
export function createBloodViewportBridge(
	wasmClient: BloodEngineWasm,
	sheetId: number,
): BloodViewportBridge {
	if (wasmClient.findSheetName(sheetId) === undefined) {
		throw new Error(`Blood sheet ${sheetId} does not exist.`);
	}

	let latestRevision = wasmClient.getRevision();
	const [revision, setRevision] = createSignal(latestRevision, { ownedWrite: true });
	const [structuralRevision, setStructuralRevision] = createSignal(latestRevision, {
		ownedWrite: true,
	});
	const rowSignals = new Map<BloodRowId, Signal<bigint>>();

	function rowRevision(rowId: BloodRowId): bigint {
		const existing = rowSignals.get(rowId);
		if (existing) return existing[0]();
		if (!getObserver()) return latestRevision;
		const created: Signal<bigint> = createSignal(latestRevision, {
			ownedWrite: true,
			unobserved: () => {
				if (rowSignals.get(rowId) === created) rowSignals.delete(rowId);
			},
		});
		rowSignals.set(rowId, created);
		return created[0]();
	}

	const unsubscribe = wasmClient.subscribe((changes) => {
		latestRevision = changes.revision;
		setRevision(changes.revision);
		if (changes.structuralChanged) setStructuralRevision(changes.revision);
		if (changes.truncated) {
			for (const [, setRowRevision] of rowSignals.values()) setRowRevision(changes.revision);
			return;
		}
		for (const { sheet, rowId } of changes.dirtyRows) {
			// Row ids repeat across sheets.
			if (sheet === sheetId) rowSignals.get(rowId)?.[1](changes.revision);
		}
	});

	return {
		client: wasmClient,
		sheetId,
		revision,
		structuralRevision,
		rowRevision,
		readViewport(startRow, rowCount, startCol, colCount) {
			structuralRevision();
			const slice = wasmClient.readViewport(sheetId, startRow, rowCount, startCol, colCount);
			if (getObserver()) for (const row of slice.rows) rowRevision(row.rowId);
			return slice;
		},
		applyBatch: (commands) => wasmClient.applyBatch(commands),
		undo: () => wasmClient.undo(),
		redo: () => wasmClient.redo(),
		dispose() {
			unsubscribe();
			rowSignals.clear();
		},
	};
}
