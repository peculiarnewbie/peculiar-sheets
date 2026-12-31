import { Result, TaggedError } from "better-result";
import {
	type BloodChangeSet,
	type BloodCommand,
	type BloodRowId,
	type BloodViewportSlice,
	CHANGE_SET_HEADER_BYTES,
	DIRTY_CELL_BYTES,
	DIRTY_ROW_BYTES,
	decodeChangeSet,
	decodeViewportSlice,
	encodeBatchCommands,
} from "./binary-protocol";

export const BLOOD_ABI_VERSION = 2;

const DEFAULT_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_INPUT_BYTES = 64 * 1024;
const SCRATCH_ALIGN = 16;
const U32_MAX = 0xffff_ffff;
const I32_MIN = -0x8000_0000;
const I32_MAX = 0x7fff_ffff;

interface BloodWasmExports {
	memory: WebAssembly.Memory;
	__wasm_call_ctors?(): void;
	blood_alloc(size: number, align: number): number;
	blood_free(ptr: number, size: number): void;
	ps_abi_version(): number;
	ps_workbook_new(): bigint;
	ps_workbook_free(h: bigint): number;
	ps_create_sheet(h: bigint, namePtr: number, nameLen: number, rows: number, cols: number): number;
	ps_find_sheet_id(h: bigint, namePtr: number, nameLen: number): number;
	ps_find_sheet_name(h: bigint, sheet: number, outPtr: number, outLen: number): number;
	ps_sheet_row_count(h: bigint, sheet: number): number;
	ps_get_revision(h: bigint): bigint;
	ps_bulk_load_i64_flat(
		h: bigint,
		sheet: number,
		rows: number,
		cols: number,
		dataPtr: number,
		dataLen: number,
	): number;
	ps_get_row_id(h: bigint, sheet: number, physRow: number): bigint;
	ps_get_physical_row(h: bigint, sheet: number, rowId: bigint): number;
	ps_get_cell_display(
		h: bigint,
		sheet: number,
		row: number,
		col: number,
		outPtr: number,
		outLen: number,
	): number;
	ps_get_formula_text(
		h: bigint,
		sheet: number,
		row: number,
		col: number,
		outPtr: number,
		outLen: number,
	): number;
	ps_apply_batch_bin(
		h: bigint,
		cmdsPtr: number,
		cmdsLen: number,
		outPtr: number,
		outLen: number,
	): number;
	ps_undo_bin(h: bigint, outPtr: number, outLen: number): number;
	ps_redo_bin(h: bigint, outPtr: number, outLen: number): number;
	ps_delete_sheet_bin(h: bigint, sheet: number, outPtr: number, outLen: number): number;
	ps_shift_formula_delta(
		h: bigint,
		srcPtr: number,
		srcLen: number,
		rowDelta: number,
		colDelta: number,
		outPtr: number,
		outLen: number,
	): number;
	ps_read_viewport_bin(
		h: bigint,
		sheet: number,
		startRow: number,
		rowCount: number,
		startCol: number,
		colCount: number,
		outPtr: number,
		outLen: number,
	): number;
}

/** The module is not a usable v2 engine (typically a stale build). */
export class BloodAbiMismatchError extends TaggedError("BloodAbiMismatchError")<{
	message: string;
	expected: number;
	actual: number | undefined;
	missingExports: readonly string[];
}> {}

/** An engine call trapped or returned an error status. */
export class BloodWasmCallError extends TaggedError("BloodWasmCallError")<{
	operation: string;
	message: string;
	status?: number;
	cause?: unknown;
}> {}

export type BloodChangeListener = (changes: BloodChangeSet) => void;

export interface CreateBloodEngineOptions {
	/** Initial output scratch size. Lower it only to exercise buffer growth. */
	initialOutputBytes?: number;
}

/** One WASM instance owning one workbook. All calls are synchronous. */
export interface BloodEngineWasm {
	/** Omit `name` for the next free `SheetN`. Throws when the name is taken (case-insensitive). */
	createSheet(name?: string, rows?: number, cols?: number): { id: number; name: string };
	findSheetId(name: string): number | undefined;
	findSheetName(sheet: number): string | undefined;
	getSheetRowCount(sheet: number): number;
	/**
	 * Delete a sheet, turning references to it into `#REF!`. This cannot be
	 * undone, and it clears the undo and redo history of the whole workbook.
	 * An unknown sheet changes nothing and notifies nobody.
	 */
	deleteSheet(sheet: number): BloodChangeSet;
	/**
	 * Load row-major integers from row 0, recalculating formulas that reference
	 * the sheet. The load bypasses undo history.
	 */
	bulkLoadI64(sheet: number, rows: number, cols: number, values: BigInt64Array): void;
	applyBatch(commands: readonly BloodCommand[]): BloodChangeSet;
	readViewport(
		sheet: number,
		startRow: number,
		rowCount: number,
		startCol: number,
		colCount: number,
	): BloodViewportSlice;
	/** `undefined` when there is nothing to undo. */
	undo(): BloodChangeSet | undefined;
	/** `undefined` when there is nothing to redo. */
	redo(): BloodChangeSet | undefined;
	getCellDisplay(sheet: number, row: number, col: number): string;
	/** `undefined` when the cell does not hold a formula. */
	getFormulaText(sheet: number, row: number, col: number): string | undefined;
	/**
	 * Formula text as it reads after being copied `rowDelta` rows down and
	 * `colDelta` columns right. `$`-locked coordinates stay, and references
	 * leaving the grid become `#REF!`. Text that is not a valid formula comes
	 * back unchanged. Does not modify the workbook.
	 */
	shiftFormulaDelta(source: string, rowDelta: number, colDelta: number): string;
	getRowId(sheet: number, physicalRow: number): BloodRowId | undefined;
	getPhysicalRow(sheet: number, rowId: BloodRowId): number | undefined;
	getRevision(): bigint;
	/** Called synchronously after every committed mutation, including undo and redo. */
	subscribe(listener: BloodChangeListener): () => void;
	dispose(): void;
}

const REQUIRED_FUNCTIONS = [
	"blood_alloc",
	"blood_free",
	"ps_abi_version",
	"ps_workbook_new",
	"ps_workbook_free",
	"ps_create_sheet",
	"ps_find_sheet_id",
	"ps_find_sheet_name",
	"ps_sheet_row_count",
	"ps_get_revision",
	"ps_bulk_load_i64_flat",
	"ps_get_row_id",
	"ps_get_physical_row",
	"ps_get_cell_display",
	"ps_get_formula_text",
	"ps_apply_batch_bin",
	"ps_undo_bin",
	"ps_redo_bin",
	"ps_delete_sheet_bin",
	"ps_shift_formula_delta",
	"ps_read_viewport_bin",
] as const satisfies readonly (keyof BloodWasmExports)[];

function checkAbi(exports: WebAssembly.Exports): BloodWasmExports {
	const missingExports: string[] = REQUIRED_FUNCTIONS.filter(
		(name) => typeof exports[name] !== "function",
	);
	if (!(exports["memory"] instanceof WebAssembly.Memory)) missingExports.push("memory");
	const versionExport = exports["ps_abi_version"];
	const actual =
		typeof versionExport === "function" ? Number(versionExport()) >>> 0 : undefined;

	if (actual !== BLOOD_ABI_VERSION || missingExports.length > 0) {
		throw new BloodAbiMismatchError({
			message: `Expected Blood engine ABI v${BLOOD_ABI_VERSION}, found v${actual ?? "?"}; missing exports: ${missingExports.join(", ") || "none"}.`,
			expected: BLOOD_ABI_VERSION,
			actual,
			missingExports,
		});
	}
	return exports as unknown as BloodWasmExports;
}

function assertU32(value: number, field: string): void {
	if (!Number.isInteger(value) || value < 0 || value > U32_MAX) {
		throw new RangeError(`${field} must be a u32, received ${value}.`);
	}
}

function assertI32(value: number, field: string): void {
	if (!Number.isInteger(value) || value < I32_MIN || value > I32_MAX) {
		throw new RangeError(`${field} must be an i32, received ${value}.`);
	}
}

/** Lower bound for the ChangeSet a batch produces; formula dependents come on top. */
function estimateChangeSetBytes(commands: readonly BloodCommand[]): number {
	let bytes = CHANGE_SET_HEADER_BYTES;
	for (const command of commands) {
		if (command.type.startsWith("SetCell")) bytes += DIRTY_CELL_BYTES + DIRTY_ROW_BYTES;
		else if (command.type === "InsertRows") bytes += command.count * DIRTY_ROW_BYTES;
	}
	return bytes;
}

/** Instantiate `ps_engine.wasm` and create an empty workbook. */
export async function createBloodEngineWasm(
	wasmSource: BufferSource | WebAssembly.Module,
	options: CreateBloodEngineOptions = {},
): Promise<BloodEngineWasm> {
	const module =
		wasmSource instanceof WebAssembly.Module ? wasmSource : await WebAssembly.compile(wasmSource);
	const instance = await WebAssembly.instantiate(module, {});
	const initialize = instance.exports["__wasm_call_ctors"];
	if (typeof initialize === "function") initialize();
	const wasm = checkAbi(instance.exports);

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();
	const listeners = new Set<BloodChangeListener>();
	let disposed = false;

	/** Run one engine call, turning traps into typed errors. */
	function call<T extends number | bigint>(operation: string, run: () => Awaited<T>): T {
		if (disposed) {
			throw new BloodWasmCallError({ operation, message: "Blood engine has been disposed." });
		}
		const result = Result.try({
			try: run,
			catch: (cause) =>
				new BloodWasmCallError({
					operation,
					message: `${operation} trapped: ${cause instanceof Error ? cause.message : String(cause)}`,
					cause,
				}),
		});
		if (Result.isError(result)) throw result.error;
		return result.value;
	}

	function failed(operation: string, status: number): BloodWasmCallError {
		return new BloodWasmCallError({
			operation,
			status,
			message: `${operation} failed with status ${status}.`,
		});
	}

	// ── Linear memory ────────────────────────────────────────────────────────
	// Never cache typed views: any engine call may grow memory and detach them.

	function allocate(size: number, align = SCRATCH_ALIGN): number {
		const ptr = call("blood_alloc", () => wasm.blood_alloc(size, align)) >>> 0;
		if (ptr === 0) {
			throw new BloodWasmCallError({
				operation: "blood_alloc",
				message: `Could not allocate ${size} bytes of WASM memory.`,
			});
		}
		return ptr;
	}

	function createScratch(initialCapacity: number) {
		let ptr = allocate(initialCapacity);
		let capacity = initialCapacity;
		return {
			get ptr() {
				return ptr;
			},
			get capacity() {
				return capacity;
			},
			/** Contents are not preserved across growth. */
			ensure(size: number) {
				if (size <= capacity) return;
				const nextCapacity = Math.max(size, capacity * 2);
				// Allocate first, so a failure leaves the current buffer usable.
				const nextPtr = allocate(nextCapacity);
				wasm.blood_free(ptr, capacity);
				ptr = nextPtr;
				capacity = nextCapacity;
			},
			free() {
				wasm.blood_free(ptr, capacity);
			},
		};
	}

	const input = createScratch(DEFAULT_INPUT_BYTES);
	const output = createScratch(
		Math.max(CHANGE_SET_HEADER_BYTES, options.initialOutputBytes ?? DEFAULT_OUTPUT_BYTES),
	);

	function writeInput(bytes: Uint8Array): void {
		input.ensure(bytes.length);
		new Uint8Array(wasm.memory.buffer, input.ptr, bytes.length).set(bytes);
	}

	/** View of the output scratch; valid only until the next engine call. */
	function outputBytes(length: number): Uint8Array {
		return new Uint8Array(wasm.memory.buffer, output.ptr, length);
	}

	/**
	 * `-needed` always exceeds the capacity that was offered, which separates it
	 * from the small negative status codes the engine uses for real errors.
	 */
	function requiredBytes(status: number): number | undefined {
		return status < 0 && -status > output.capacity ? -status : undefined;
	}

	/** Side-effect-free call: grow and repeat until the result fits. */
	function readOutput(operation: string, run: (ptr: number, capacity: number) => number): number {
		for (;;) {
			const status = call(operation, () => run(output.ptr, output.capacity));
			if (status >= 0) return status;
			const needed = requiredBytes(status);
			if (needed === undefined) throw failed(operation, status);
			output.ensure(needed);
		}
	}

	const workbook = call("ps_workbook_new", () => wasm.ps_workbook_new());
	if (workbook === 0n) throw failed("ps_workbook_new", 0);

	function getRevision(): bigint {
		return BigInt.asUintN(64, call("ps_get_revision", () => wasm.ps_get_revision(workbook)));
	}

	// ── Mutations ────────────────────────────────────────────────────────────

	function emit(changes: BloodChangeSet): void {
		for (const listener of [...listeners]) listener(changes);
	}

	function unknownChanges(): BloodChangeSet {
		return {
			revision: getRevision(),
			structuralChanged: true,
			dirtyCells: [],
			dirtyRows: [],
			truncated: true,
		};
	}

	/**
	 * Run a call that mutates and then reports. If the report does not fit, the
	 * mutation may already be committed, and repeating it would apply it twice.
	 * The revision tells the two cases apart.
	 */
	function mutate(
		operation: string,
		run: (ptr: number, capacity: number) => number,
	): BloodChangeSet | undefined {
		for (;;) {
			const before = getRevision();
			const status = call(operation, () => run(output.ptr, output.capacity));
			if (status === 0) return undefined;

			let changes: BloodChangeSet;
			if (status > 0) {
				changes = decodeChangeSet(outputBytes(status));
			} else {
				const needed = requiredBytes(status);
				if (needed === undefined) throw failed(operation, status);
				output.ensure(needed);
				if (getRevision() === before) continue;
				changes = unknownChanges();
			}
			if (changes.revision !== before) emit(changes);
			return changes;
		}
	}

	function findSheetId(name: string): number | undefined {
		const bytes = encoder.encode(name);
		writeInput(bytes);
		const id = call("ps_find_sheet_id", () =>
			wasm.ps_find_sheet_id(workbook, input.ptr, bytes.length),
		);
		return id < 0 ? undefined : id;
	}

	function nextSheetName(): string {
		let index = 1;
		while (findSheetId(`Sheet${index}`) !== undefined) index += 1;
		return `Sheet${index}`;
	}

	return {
		createSheet(requestedName, rows = 0, cols = 0) {
			assertU32(rows, "rows");
			assertU32(cols, "cols");
			const name = requestedName ?? nextSheetName();
			// The engine would silently rebind the name to the new sheet.
			if (findSheetId(name) !== undefined) {
				throw new BloodWasmCallError({
					operation: "ps_create_sheet",
					message: `Sheet "${name}" already exists.`,
				});
			}
			const bytes = encoder.encode(name);
			writeInput(bytes);
			const id = call("ps_create_sheet", () =>
				wasm.ps_create_sheet(workbook, input.ptr, bytes.length, rows, cols),
			);
			if (id < 0) throw failed("ps_create_sheet", id);
			return { id, name };
		},
		findSheetId,
		findSheetName(sheet) {
			assertU32(sheet, "sheet");
			const status = call("ps_find_sheet_name", () =>
				wasm.ps_find_sheet_name(workbook, sheet, output.ptr, output.capacity),
			);
			if (status < 0 && requiredBytes(status) === undefined) return undefined;
			const length =
				status >= 0
					? status
					: readOutput("ps_find_sheet_name", (ptr, capacity) =>
							wasm.ps_find_sheet_name(workbook, sheet, ptr, capacity),
						);
			return decoder.decode(outputBytes(length));
		},
		getSheetRowCount(sheet) {
			assertU32(sheet, "sheet");
			return call("ps_sheet_row_count", () => wasm.ps_sheet_row_count(workbook, sheet)) >>> 0;
		},
		deleteSheet(sheet) {
			assertU32(sheet, "sheet");
			const changes = mutate("ps_delete_sheet_bin", (ptr, capacity) =>
				wasm.ps_delete_sheet_bin(workbook, sheet, ptr, capacity),
			);
			if (changes === undefined) throw failed("ps_delete_sheet_bin", 0);
			return changes;
		},
		bulkLoadI64(sheet, rows, cols, values) {
			assertU32(sheet, "sheet");
			assertU32(rows, "rows");
			assertU32(cols, "cols");
			if (values.length !== rows * cols) {
				throw new RangeError(`Expected ${rows * cols} values, received ${values.length}.`);
			}
			if (values.length === 0) return;
			// One-off allocation: bulk data would pin a very large scratch buffer.
			const ptr = allocate(values.byteLength);
			let status: number;
			try {
				new BigInt64Array(wasm.memory.buffer, ptr, values.length).set(values);
				status = call("ps_bulk_load_i64_flat", () =>
					wasm.ps_bulk_load_i64_flat(workbook, sheet, rows, cols, ptr, values.length),
				);
			} finally {
				wasm.blood_free(ptr, values.byteLength);
			}
			if (status !== rows) throw failed("ps_bulk_load_i64_flat", status);
			emit(unknownChanges());
		},
		applyBatch(commands) {
			const bytes = encodeBatchCommands(commands);
			writeInput(bytes);
			output.ensure(estimateChangeSetBytes(commands));
			const changes = mutate("ps_apply_batch_bin", (ptr, capacity) =>
				wasm.ps_apply_batch_bin(workbook, input.ptr, bytes.length, ptr, capacity),
			);
			if (changes === undefined) throw failed("ps_apply_batch_bin", 0);
			return changes;
		},
		readViewport(sheet, startRow, rowCount, startCol, colCount) {
			assertU32(sheet, "sheet");
			assertU32(startRow, "startRow");
			assertU32(rowCount, "rowCount");
			assertU32(startCol, "startCol");
			assertU32(colCount, "colCount");
			// The engine adds these in u32 arithmetic.
			assertU32(startRow + rowCount, "startRow + rowCount");
			assertU32(startCol + colCount, "startCol + colCount");
			const length = readOutput("ps_read_viewport_bin", (ptr, capacity) =>
				wasm.ps_read_viewport_bin(
					workbook,
					sheet,
					startRow,
					rowCount,
					startCol,
					colCount,
					ptr,
					capacity,
				),
			);
			return decodeViewportSlice(outputBytes(length));
		},
		undo: () => mutate("ps_undo_bin", (ptr, capacity) => wasm.ps_undo_bin(workbook, ptr, capacity)),
		redo: () => mutate("ps_redo_bin", (ptr, capacity) => wasm.ps_redo_bin(workbook, ptr, capacity)),
		getCellDisplay(sheet, row, col) {
			assertU32(sheet, "sheet");
			assertU32(row, "row");
			assertU32(col, "col");
			const length = readOutput("ps_get_cell_display", (ptr, capacity) =>
				wasm.ps_get_cell_display(workbook, sheet, row, col, ptr, capacity),
			);
			return decoder.decode(outputBytes(length));
		},
		getFormulaText(sheet, row, col) {
			assertU32(sheet, "sheet");
			assertU32(row, "row");
			assertU32(col, "col");
			const length = readOutput("ps_get_formula_text", (ptr, capacity) =>
				wasm.ps_get_formula_text(workbook, sheet, row, col, ptr, capacity),
			);
			return length === 0 ? undefined : decoder.decode(outputBytes(length));
		},
		shiftFormulaDelta(source, rowDelta, colDelta) {
			assertI32(rowDelta, "rowDelta");
			assertI32(colDelta, "colDelta");
			const bytes = encoder.encode(source);
			writeInput(bytes);
			const length = readOutput("ps_shift_formula_delta", (ptr, capacity) =>
				wasm.ps_shift_formula_delta(
					workbook,
					input.ptr,
					bytes.length,
					rowDelta,
					colDelta,
					ptr,
					capacity,
				),
			);
			return decoder.decode(outputBytes(length));
		},
		getRowId(sheet, physicalRow) {
			assertU32(sheet, "sheet");
			assertU32(physicalRow, "physicalRow");
			const id = call("ps_get_row_id", () => wasm.ps_get_row_id(workbook, sheet, physicalRow));
			// Row ids start at 1; 0 means the row does not exist.
			return id === 0n ? undefined : BigInt.asUintN(64, id);
		},
		getPhysicalRow(sheet, rowId) {
			assertU32(sheet, "sheet");
			const row = call("ps_get_physical_row", () =>
				wasm.ps_get_physical_row(workbook, sheet, rowId),
			);
			return row < 0 ? undefined : row;
		},
		getRevision,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		dispose() {
			if (disposed) return;
			call("ps_workbook_free", () => wasm.ps_workbook_free(workbook));
			input.free();
			output.free();
			listeners.clear();
			disposed = true;
		},
	};
}
