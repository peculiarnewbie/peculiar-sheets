/**
 * Blood engine binary wire protocol, ABI v2.
 *
 * Pure and dependency-free: every function maps between typed objects and
 * little-endian bytes. Nothing here knows about WASM memory.
 */

/** Stable row identity. Unique within a sheet, not across sheets. */
export type BloodRowId = bigint;

export type BloodCommand =
	| { type: "SetCellEmpty"; sheet: number; row: number; col: number }
	| { type: "SetCellI64"; sheet: number; row: number; col: number; value: number | bigint }
	| { type: "SetCellF64"; sheet: number; row: number; col: number; value: number }
	| { type: "SetCellBool"; sheet: number; row: number; col: number; value: boolean }
	/** Text starting with `=` is parsed by the engine as a formula. */
	| { type: "SetCellStr"; sheet: number; row: number; col: number; value: string }
	| { type: "InsertRows"; sheet: number; atRow: number; count: number }
	| { type: "DeleteRows"; sheet: number; atRow: number; count: number }
	/** `rowIds` is the complete new physical order of the sheet. */
	| { type: "ReorderRows"; sheet: number; rowIds: ArrayLike<BloodRowId> }
	/** `null` clears the override. */
	| { type: "SetRowHeight"; sheet: number; rowId: BloodRowId; height: number | null }
	/** `null` clears the override. */
	| { type: "SetColWidth"; sheet: number; col: number; width: number | null }
	| { type: "InsertCols"; sheet: number; atCol: number; count: number }
	| { type: "DeleteCols"; sheet: number; atCol: number; count: number }
	/** The engine ignores a blank name and a name another sheet has (case-insensitive). */
	| { type: "RenameSheet"; sheet: number; newName: string };

export interface BloodDirtyCell {
	sheet: number;
	row: number;
	col: number;
	rowId: BloodRowId;
}

export interface BloodDirtyRow {
	sheet: number;
	row: number;
	rowId: BloodRowId;
}

export interface BloodChangeSet {
	revision: bigint;
	structuralChanged: boolean;
	dirtyCells: BloodDirtyCell[];
	dirtyRows: BloodDirtyRow[];
	/**
	 * True when a mutation committed but its dirty lists are not available, so
	 * consumers must treat everything as dirty. Never set by `decodeChangeSet`;
	 * the client sets it for bulk loads and oversized change sets.
	 */
	truncated: boolean;
}

export const BLOOD_ERROR_CODES = [
	"#REF!",
	"#CYCLE!",
	"#DIV/0!",
	"#VALUE!",
	"#NAME?",
	"#N/A",
	"#PARSE!",
	"#NUM!",
	"#SPILL!",
	"#CALC!",
] as const;

export type BloodErrorText = (typeof BLOOD_ERROR_CODES)[number];

export type BloodCellContent =
	| { kind: "empty"; value: null }
	/** `bigint` only when the i64 is outside JavaScript's safe integer range. */
	| { kind: "int"; value: number | bigint }
	| { kind: "float"; value: number }
	| { kind: "bool"; value: boolean }
	| { kind: "text"; value: string }
	| { kind: "error"; value: BloodErrorText };

export type BloodViewportCell = BloodCellContent & { col: number; isFormula: boolean };

export interface BloodViewportRow {
	row: number;
	rowId: BloodRowId;
	top: number;
	height: number;
	cells: BloodViewportCell[];
}

export interface BloodViewportSlice {
	revision: bigint;
	totalRows: number;
	totalCols: number;
	totalHeight: number;
	startRow: number;
	startCol: number;
	returnedCols: number;
	rows: BloodViewportRow[];
}

export const CHANGE_SET_HEADER_BYTES = 20;
export const DIRTY_CELL_BYTES = 20;
export const DIRTY_ROW_BYTES = 16;
export const VIEWPORT_HEADER_BYTES = 40;
export const VIEWPORT_ROW_HEADER_BYTES = 28;

const OPCODES = {
	SetCellEmpty: 1,
	SetCellI64: 2,
	SetCellF64: 3,
	SetCellBool: 4,
	SetCellStr: 5,
	InsertRows: 6,
	DeleteRows: 7,
	ReorderRows: 8,
	SetRowHeight: 9,
	SetColWidth: 10,
	InsertCols: 11,
	DeleteCols: 12,
	RenameSheet: 13,
} as const satisfies Record<BloodCommand["type"], number>;

const U32_MAX = 0xffff_ffff;
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const I64_MIN = -0x8000_0000_0000_0000n;
const I64_MAX = 0x7fff_ffff_ffff_ffffn;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Growable little-endian writer. Integer writes are range-checked: DataView would wrap silently. */
class ByteWriter {
	private bytes: Uint8Array<ArrayBuffer>;
	private view: DataView;
	private length = 0;

	constructor(capacity: number) {
		this.bytes = new Uint8Array(capacity);
		this.view = new DataView(this.bytes.buffer);
	}

	/** Reserve `size` bytes and return their offset. */
	private reserve(size: number): number {
		const offset = this.length;
		const needed = offset + size;
		if (needed > this.bytes.length) {
			const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
			grown.set(this.bytes.subarray(0, offset));
			this.bytes = grown;
			this.view = new DataView(grown.buffer);
		}
		this.length = needed;
		return offset;
	}

	u8(value: number): void {
		const offset = this.reserve(1);
		this.view.setUint8(offset, value);
	}

	u32(value: number, field: string): void {
		if (!Number.isInteger(value) || value < 0 || value > U32_MAX) {
			throw new RangeError(`${field} must be a u32, received ${value}.`);
		}
		const offset = this.reserve(4);
		this.view.setUint32(offset, value, true);
	}

	u64(value: bigint, field: string): void {
		if (value < 0n || value > U64_MAX) {
			throw new RangeError(`${field} must be a u64, received ${value}.`);
		}
		const offset = this.reserve(8);
		this.view.setBigUint64(offset, value, true);
	}

	i64(value: number | bigint, field: string): void {
		if (typeof value === "number" && !Number.isSafeInteger(value)) {
			throw new RangeError(`${field} must be a safe integer or bigint, received ${value}.`);
		}
		const integer = BigInt(value);
		if (integer < I64_MIN || integer > I64_MAX) {
			throw new RangeError(`${field} must be an i64, received ${integer}.`);
		}
		const offset = this.reserve(8);
		this.view.setBigInt64(offset, integer, true);
	}

	f64(value: number): void {
		const offset = this.reserve(8);
		this.view.setFloat64(offset, value, true);
	}

	utf8(value: string): void {
		const lengthOffset = this.reserve(4);
		// UTF-8 needs at most 3 bytes per UTF-16 code unit.
		const start = this.reserve(value.length * 3);
		const { written } = textEncoder.encodeInto(value, this.bytes.subarray(start));
		this.view.setUint32(lengthOffset, written, true);
		this.length = start + written;
	}

	finish(): Uint8Array<ArrayBuffer> {
		return this.bytes.subarray(0, this.length);
	}
}

function overrideSize(value: number | null, field: string): number {
	if (value === null) return 0;
	if (!Number.isFinite(value)) throw new RangeError(`${field} must be finite, received ${value}.`);
	return value;
}

/** Encode commands for `ps_apply_batch_bin`. */
export function encodeBatchCommands(commands: readonly BloodCommand[]): Uint8Array<ArrayBuffer> {
	const writer = new ByteWriter(4 + commands.length * 24);
	writer.u32(commands.length, "command count");

	for (const command of commands) {
		writer.u8(OPCODES[command.type]);
		writer.u32(command.sheet, "sheet");
		switch (command.type) {
			case "SetCellEmpty":
			case "SetCellI64":
			case "SetCellF64":
			case "SetCellBool":
			case "SetCellStr":
				writer.u32(command.row, "row");
				writer.u32(command.col, "col");
				if (command.type === "SetCellI64") writer.i64(command.value, "value");
				else if (command.type === "SetCellF64") writer.f64(command.value);
				else if (command.type === "SetCellBool") writer.u8(command.value ? 1 : 0);
				else if (command.type === "SetCellStr") writer.utf8(command.value);
				break;
			case "InsertRows":
			case "DeleteRows":
				writer.u32(command.atRow, "atRow");
				writer.u32(command.count, "count");
				break;
			case "ReorderRows": {
				const { rowIds } = command;
				writer.u32(rowIds.length, "row id count");
				for (let index = 0; index < rowIds.length; index += 1) {
					const rowId = rowIds[index];
					if (rowId === undefined) throw new RangeError(`rowIds[${index}] is missing.`);
					writer.u64(rowId, "rowId");
				}
				break;
			}
			case "SetRowHeight":
				writer.u64(command.rowId, "rowId");
				writer.f64(overrideSize(command.height, "height"));
				break;
			case "SetColWidth":
				writer.u32(command.col, "col");
				writer.f64(overrideSize(command.width, "width"));
				break;
			case "InsertCols":
			case "DeleteCols":
				writer.u32(command.atCol, "atCol");
				writer.u32(command.count, "count");
				break;
			case "RenameSheet":
				writer.utf8(command.newName);
				break;
		}
	}
	return writer.finish();
}

function viewOf(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function assertConsumed(kind: string, consumed: number, available: number): void {
	if (consumed !== available) {
		throw new RangeError(`Malformed ${kind}: decoded ${consumed} of ${available} bytes.`);
	}
}

/** Decode a complete `ChangeSet` buffer. Throws `RangeError` on a length mismatch. */
export function decodeChangeSet(bytes: Uint8Array): BloodChangeSet {
	const view = viewOf(bytes);
	const revision = view.getBigUint64(0, true);
	const structuralChanged = view.getUint8(8) !== 0;
	const cellCount = view.getUint32(12, true);
	const rowCount = view.getUint32(16, true);
	assertConsumed(
		"ChangeSet",
		CHANGE_SET_HEADER_BYTES + cellCount * DIRTY_CELL_BYTES + rowCount * DIRTY_ROW_BYTES,
		bytes.byteLength,
	);

	let offset = CHANGE_SET_HEADER_BYTES;
	const dirtyCells: BloodDirtyCell[] = [];
	for (let index = 0; index < cellCount; index += 1) {
		dirtyCells.push({
			sheet: view.getUint32(offset, true),
			row: view.getUint32(offset + 4, true),
			col: view.getUint32(offset + 8, true),
			rowId: view.getBigUint64(offset + 12, true),
		});
		offset += DIRTY_CELL_BYTES;
	}

	const dirtyRows: BloodDirtyRow[] = [];
	for (let index = 0; index < rowCount; index += 1) {
		dirtyRows.push({
			sheet: view.getUint32(offset, true),
			row: view.getUint32(offset + 4, true),
			rowId: view.getBigUint64(offset + 8, true),
		});
		offset += DIRTY_ROW_BYTES;
	}

	return { revision, structuralChanged, dirtyCells, dirtyRows, truncated: false };
}

/** Decode a complete `ViewportSlice` buffer. Throws `RangeError` when malformed. */
export function decodeViewportSlice(bytes: Uint8Array): BloodViewportSlice {
	const view = viewOf(bytes);
	const startCol = view.getUint32(32, true);
	const returnedRows = view.getUint32(28, true);
	const returnedCols = view.getUint32(36, true);
	const rows: BloodViewportRow[] = [];
	let offset = VIEWPORT_HEADER_BYTES;

	for (let rowIndex = 0; rowIndex < returnedRows; rowIndex += 1) {
		const cells: BloodViewportCell[] = [];
		const row: BloodViewportRow = {
			row: view.getUint32(offset, true),
			rowId: view.getBigUint64(offset + 4, true),
			top: view.getFloat64(offset + 12, true),
			height: view.getFloat64(offset + 20, true),
			cells,
		};
		offset += VIEWPORT_ROW_HEADER_BYTES;

		for (let colIndex = 0; colIndex < returnedCols; colIndex += 1) {
			const tag = view.getUint8(offset);
			offset += 1;
			const col = startCol + colIndex;
			const isFormula = (tag & 0x80) !== 0;
			switch (tag & 0x0f) {
				case 0:
					cells.push({ col, isFormula, kind: "empty", value: null });
					break;
				case 1: {
					const exact = view.getBigInt64(offset, true);
					const value = Number(exact);
					cells.push({
						col,
						isFormula,
						kind: "int",
						value: Number.isSafeInteger(value) ? value : exact,
					});
					offset += 8;
					break;
				}
				case 2:
					cells.push({ col, isFormula, kind: "float", value: view.getFloat64(offset, true) });
					offset += 8;
					break;
				case 3:
					cells.push({ col, isFormula, kind: "bool", value: view.getUint8(offset) !== 0 });
					offset += 1;
					break;
				case 4: {
					const length = view.getUint32(offset, true);
					offset += 4;
					if (offset + length > bytes.byteLength) {
						throw new RangeError(`Malformed ViewportSlice: text overruns buffer at ${offset}.`);
					}
					const value = textDecoder.decode(bytes.subarray(offset, offset + length));
					cells.push({ col, isFormula, kind: "text", value });
					offset += length;
					break;
				}
				case 5: {
					const code = view.getUint8(offset);
					const value = BLOOD_ERROR_CODES[code];
					if (value === undefined) {
						throw new RangeError(`Malformed ViewportSlice: unknown error code ${code}.`);
					}
					cells.push({ col, isFormula, kind: "error", value });
					offset += 1;
					break;
				}
				default:
					throw new RangeError(`Malformed ViewportSlice: unknown cell tag ${tag}.`);
			}
		}
		rows.push(row);
	}
	assertConsumed("ViewportSlice", offset, bytes.byteLength);

	return {
		revision: view.getBigUint64(0, true),
		totalRows: view.getUint32(8, true),
		totalCols: view.getUint32(12, true),
		totalHeight: view.getFloat64(16, true),
		startRow: view.getUint32(24, true),
		startCol,
		returnedCols,
		rows,
	};
}
