import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createEffect, createRoot, flush } from "solid-js";
import type { FormulaEngineAddress } from "../../../packages/spreadsheets/src/workbook/formula-engine";
import {
	BLOOD_ERROR_CODES,
	type BloodChangeSet,
	type BloodCommand,
	type BloodRowId,
	decodeChangeSet,
	decodeViewportSlice,
	encodeBatchCommands,
} from "./binary-protocol";
import {
	BLOOD_ABI_VERSION,
	BloodAbiMismatchError,
	type BloodEngineWasm,
	BloodWasmCallError,
	type CreateBloodEngineOptions,
	createBloodEngineWasm,
} from "./blood-wasm-client";
import { createBloodFormulaEngine, createBloodViewportBridge } from "./peculiar-adapter";

// ── Protocol: no WASM involved ───────────────────────────────────────────────

/** Little-endian byte builder, written independently of the encoder under test. */
function le(...parts: ["u8" | "u32" | "u64" | "i64" | "f64" | "utf8", number | bigint | string][]) {
	const out: number[] = [];
	for (const [type, value] of parts) {
		const view = new DataView(new ArrayBuffer(8));
		if (type === "utf8") {
			out.push(...new TextEncoder().encode(String(value)));
			continue;
		}
		const size = type === "u8" ? 1 : type === "u32" ? 4 : 8;
		if (type === "u8") view.setUint8(0, Number(value));
		else if (type === "u32") view.setUint32(0, Number(value), true);
		else if (type === "u64") view.setBigUint64(0, BigInt(value), true);
		else if (type === "i64") view.setBigInt64(0, BigInt(value), true);
		else view.setFloat64(0, Number(value), true);
		out.push(...new Uint8Array(view.buffer, 0, size));
	}
	return new Uint8Array(out);
}

describe("binary protocol", () => {
	test("encodes every opcode to the documented layout", () => {
		const commands: BloodCommand[] = [
			{ type: "SetCellEmpty", sheet: 1, row: 2, col: 3 },
			{ type: "SetCellI64", sheet: 1, row: 2, col: 3, value: -5n },
			{ type: "SetCellF64", sheet: 1, row: 2, col: 3, value: 1.5 },
			{ type: "SetCellBool", sheet: 1, row: 2, col: 3, value: true },
			{ type: "SetCellStr", sheet: 1, row: 2, col: 3, value: "é€😀" },
			{ type: "InsertRows", sheet: 1, atRow: 4, count: 5 },
			{ type: "DeleteRows", sheet: 1, atRow: 4, count: 5 },
			{ type: "ReorderRows", sheet: 1, rowIds: [9n, 0xffff_ffff_ffff_ffffn] },
			{ type: "SetRowHeight", sheet: 1, rowId: 7n, height: 44 },
			{ type: "SetRowHeight", sheet: 1, rowId: 7n, height: null },
			{ type: "SetColWidth", sheet: 1, col: 6, width: 80.5 },
			{ type: "InsertCols", sheet: 1, atCol: 4, count: 5 },
			{ type: "DeleteCols", sheet: 1, atCol: 4, count: 5 },
			{ type: "RenameSheet", sheet: 1, newName: "Größe 📏" },
		];
		const cell = [["u32", 1], ["u32", 2], ["u32", 3]] as Parameters<typeof le>;
		expect(encodeBatchCommands(commands)).toEqual(
			le(
				["u32", 14],
				["u8", 1], ...cell,
				["u8", 2], ...cell, ["i64", -5],
				["u8", 3], ...cell, ["f64", 1.5],
				["u8", 4], ...cell, ["u8", 1],
				["u8", 5], ...cell, ["u32", 9], ["utf8", "é€😀"],
				["u8", 6], ["u32", 1], ["u32", 4], ["u32", 5],
				["u8", 7], ["u32", 1], ["u32", 4], ["u32", 5],
				["u8", 8], ["u32", 1], ["u32", 2], ["u64", 9], ["u64", 0xffff_ffff_ffff_ffffn],
				["u8", 9], ["u32", 1], ["u64", 7], ["f64", 44],
				["u8", 9], ["u32", 1], ["u64", 7], ["f64", 0],
				["u8", 10], ["u32", 1], ["u32", 6], ["f64", 80.5],
				["u8", 11], ["u32", 1], ["u32", 4], ["u32", 5],
				["u8", 12], ["u32", 1], ["u32", 4], ["u32", 5],
				["u8", 13], ["u32", 1], ["u32", 12], ["utf8", "Größe 📏"],
			),
		);
	});

	test("rejects integers the wire format would wrap", () => {
		const encode = (command: BloodCommand) => () => encodeBatchCommands([command]);
		expect(encode({ type: "SetCellEmpty", sheet: 0, row: -1, col: 0 })).toThrow(RangeError);
		expect(encode({ type: "SetCellEmpty", sheet: 0, row: 2 ** 32, col: 0 })).toThrow(RangeError);
		expect(encode({ type: "SetCellI64", sheet: 0, row: 0, col: 0, value: 1.5 })).toThrow(RangeError);
		expect(encode({ type: "SetCellI64", sheet: 0, row: 0, col: 0, value: 2n ** 63n })).toThrow(RangeError);
		expect(encode({ type: "SetRowHeight", sheet: 0, rowId: -1n, height: 1 })).toThrow(RangeError);
		expect(encode({ type: "InsertCols", sheet: 0, atCol: -1, count: 1 })).toThrow(RangeError);
		expect(encode({ type: "DeleteCols", sheet: 0, atCol: 0, count: 2 ** 32 })).toThrow(RangeError);
		expect(encode({ type: "RenameSheet", sheet: -1, newName: "S" })).toThrow(RangeError);
	});

	test("decodes a change set, including from an offset subarray", () => {
		const bytes = le(
			["u64", 12], ["u8", 1], ["u8", 0], ["u8", 0], ["u8", 0], ["u32", 1], ["u32", 1],
			["u32", 2], ["u32", 3], ["u32", 4], ["u64", 2n ** 60n],
			["u32", 2], ["u32", 3], ["u64", 2n ** 60n],
		);
		const padded = new Uint8Array(bytes.length + 3);
		padded.set(bytes, 3);
		expect(decodeChangeSet(padded.subarray(3))).toEqual({
			revision: 12n,
			structuralChanged: true,
			dirtyCells: [{ sheet: 2, row: 3, col: 4, rowId: 2n ** 60n }],
			dirtyRows: [{ sheet: 2, row: 3, rowId: 2n ** 60n }],
			truncated: false,
		});
		expect(() => decodeChangeSet(bytes.subarray(0, -1))).toThrow(RangeError);
	});

	test("decodes every viewport cell tag", () => {
		const header = (cols: number) =>
			[
				["u64", 5], ["u32", 100], ["u32", 20], ["f64", 2816], ["u32", 10], ["u32", 1], ["u32", 2], ["u32", cols],
				["u32", 10], ["u64", 11], ["f64", 280], ["f64", 44],
			] as Parameters<typeof le>;
		const bytes = le(
			...header(8),
			["u8", 0],
			["u8", 0x81], ["i64", -42],
			["u8", 1], ["i64", 2n ** 53n + 1n],
			["u8", 2], ["f64", 0.1],
			["u8", 3], ["u8", 1],
			["u8", 4], ["u32", 4], ["utf8", "😀"],
			["u8", 0x85], ["u8", 2],
			["u8", 0x80],
		);
		const slice = decodeViewportSlice(bytes);
		expect(slice).toMatchObject({
			revision: 5n, totalRows: 100, totalCols: 20, totalHeight: 2816, startRow: 10, startCol: 2, returnedCols: 8,
		});
		expect(slice.rows).toEqual([
			{
				row: 10, rowId: 11n, top: 280, height: 44,
				cells: [
					{ col: 2, isFormula: false, kind: "empty", value: null },
					{ col: 3, isFormula: true, kind: "int", value: -42 },
					{ col: 4, isFormula: false, kind: "int", value: 2n ** 53n + 1n },
					{ col: 5, isFormula: false, kind: "float", value: 0.1 },
					{ col: 6, isFormula: false, kind: "bool", value: true },
					{ col: 7, isFormula: false, kind: "text", value: "😀" },
					{ col: 8, isFormula: true, kind: "error", value: "#DIV/0!" },
					{ col: 9, isFormula: true, kind: "empty", value: null },
				],
			},
		]);

		expect(BLOOD_ERROR_CODES[7]).toBe("#NUM!");
		expect(BLOOD_ERROR_CODES[8]).toBe("#SPILL!");
		expect(BLOOD_ERROR_CODES[9]).toBe("#CALC!");
		for (const [code, text] of BLOOD_ERROR_CODES.entries()) {
			const [row] = decodeViewportSlice(le(...header(1), ["u8", 5], ["u8", code])).rows;
			expect(row?.cells[0]?.value).toBe(text);
		}
		expect(() => decodeViewportSlice(le(...header(1), ["u8", 5], ["u8", 10]))).toThrow(RangeError);
		expect(() => decodeViewportSlice(le(...header(1), ["u8", 6]))).toThrow(RangeError);
		expect(() => decodeViewportSlice(bytes.subarray(0, -1))).toThrow(RangeError);
	});
});

test("rejects a module that is not a v2 engine", async () => {
	const emptyModule = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
	await expect(createBloodEngineWasm(emptyModule)).rejects.toBeInstanceOf(BloodAbiMismatchError);
});

// ── Integration: requires the v2 ps_engine.wasm ──────────────────────────────

const wasmModule = await WebAssembly.compile(
	await readFile(new URL("../out/ps_engine.wasm", import.meta.url)),
);
const abiError = await createBloodEngineWasm(wasmModule).then(
	(client) => {
		client.dispose();
		return undefined;
	},
	(error: unknown) => error,
);
if (abiError !== undefined && !(abiError instanceof BloodAbiMismatchError)) throw abiError;
if (abiError) console.warn(`SKIPPING integration tests: ${abiError.message}`);
const integration = describe.skipIf(abiError !== undefined);

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function openClient(options?: CreateBloodEngineOptions): Promise<BloodEngineWasm> {
	const client = await createBloodEngineWasm(wasmModule, options);
	cleanups.push(() => client.dispose());
	return client;
}

function values(client: BloodEngineWasm, sheet: number, rows: number, cols: number) {
	return client.readViewport(sheet, 0, rows, 0, cols).rows.map((row) => row.cells.map((cell) => cell.value));
}

function rowIdAt(client: BloodEngineWasm, sheet: number, row: number): BloodRowId {
	const rowId = client.getRowId(sheet, row);
	if (rowId === undefined) throw new Error(`row ${row} has no id`);
	return rowId;
}

function setInt(sheet: number, row: number, col: number, value: number): BloodCommand {
	return { type: "SetCellI64", sheet, row, col, value };
}

function setStr(sheet: number, row: number, col: number, value: string): BloodCommand {
	return { type: "SetCellStr", sheet, row, col, value };
}

const positions = (changes: BloodChangeSet | undefined) =>
	changes?.dirtyCells.map(({ sheet, row, col }) => `${sheet}:${row}:${col}`).sort();

integration(`WASM client (ABI v${BLOOD_ABI_VERSION})`, () => {
	test("manages sheets, row ids and names", async () => {
		const client = await openClient();
		const first = client.createSheet(undefined, 3, 2);
		const second = client.createSheet("Größe 📏");
		expect(first).toEqual({ id: 0, name: "Sheet1" });
		expect(client.findSheetId("sheet1")).toBe(0);
		expect(client.findSheetId("missing")).toBeUndefined();
		expect(client.findSheetName(second.id)).toBe("Größe 📏");
		expect(client.findSheetName(99)).toBeUndefined();
		expect(client.getSheetRowCount(0)).toBe(3);
		expect(client.getPhysicalRow(0, rowIdAt(client, 0, 2))).toBe(2);
		expect(client.getRowId(0, 3)).toBeUndefined();
		expect(client.getPhysicalRow(0, 999n)).toBeUndefined();
		expect(() => client.createSheet("SHEET1")).toThrow(BloodWasmCallError);
		expect(() => client.readViewport(99, 0, 1, 0, 1)).toThrow(BloodWasmCallError);
	});

	test("applies every cell type, formulas and cross-sheet references in one batch", async () => {
		const client = await openClient();
		const data = client.createSheet("Data", 3, 4).id;
		const summary = client.createSheet("My Summary", 1, 1).id;
		const revisions: bigint[] = [];
		client.subscribe((changes) => revisions.push(changes.revision));

		const changes = client.applyBatch([
			setInt(data, 0, 0, 21),
			{ type: "SetCellF64", sheet: data, row: 0, col: 1, value: 0.25 },
			{ type: "SetCellBool", sheet: data, row: 0, col: 2, value: true },
			setStr(data, 0, 3, "naïve 😀"),
			setStr(data, 1, 0, "=A1*2"),
			setStr(data, 1, 1, "=1/0"),
			{ type: "SetCellI64", sheet: data, row: 1, col: 2, value: -(2n ** 63n) },
			setStr(summary, 0, 0, "=SUM(Data!A1:A2)"),
		]);

		expect(revisions).toEqual([changes.revision]);
		expect(client.getRevision()).toBe(changes.revision);
		expect(changes.dirtyCells).toHaveLength(8);
		expect(values(client, data, 2, 4)).toEqual([
			[21, 0.25, true, "naïve 😀"],
			[42, "#DIV/0!", -(2n ** 63n), null],
		]);
		const [, row] = client.readViewport(data, 0, 2, 0, 2).rows;
		expect(row?.cells).toEqual([
			{ col: 0, isFormula: true, kind: "int", value: 42 },
			{ col: 1, isFormula: true, kind: "error", value: "#DIV/0!" },
		]);
		expect(values(client, summary, 1, 1)).toEqual([[63]]);
		expect(client.getCellDisplay(summary, 0, 0)).toBe("63");
		expect(client.getFormulaText(summary, 0, 0)).toBe("=SUM(Data!A1:A2)");
		expect(client.getFormulaText(data, 0, 0)).toBeUndefined();

		expect(positions(client.applyBatch([setInt(data, 0, 0, 1)]))).toEqual(
			[`${data}:0:0`, `${data}:1:0`, `${summary}:0:0`].sort(),
		);
		client.applyBatch([{ type: "SetCellEmpty", sheet: data, row: 0, col: 0 }]);
		expect(values(client, data, 1, 1)).toEqual([[null]]);
	});

	test("reports engine error codes", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 1, 6).id;
		client.applyBatch([
			setStr(sheet, 0, 0, "=Missing!A1"),
			setStr(sheet, 0, 1, "=B1"),
			setStr(sheet, 0, 2, "=1/0"),
			setStr(sheet, 0, 3, '="x"*2'),
			setStr(sheet, 0, 4, "=NOPE(1)"),
			setStr(sheet, 0, 5, "=1+"),
		]);
		expect(values(client, sheet, 1, 6)).toEqual([
			["#REF!", "#CYCLE!", "#DIV/0!", "#VALUE!", "#NAME?", "#PARSE!"],
		]);
	});

	test("inserts, deletes and reorders rows with stable ids", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 3, 2).id;
		client.applyBatch([0, 1, 2].flatMap((row) => [
			setInt(sheet, row, 0, row + 1),
			setStr(sheet, row, 1, `=A${row + 1}*10`),
		]));
		const ids = [0, 1, 2].map((row) => rowIdAt(client, sheet, row));
		const [a, b, c] = ids as [BloodRowId, BloodRowId, BloodRowId];

		const inserted = client.applyBatch([{ type: "InsertRows", sheet, atRow: 1, count: 2 }]);
		expect(inserted.structuralChanged).toBe(true);
		expect(client.getPhysicalRow(sheet, b)).toBe(3);
		expect(client.getFormulaText(sheet, 3, 1)).toBe("=A4*10");

		client.applyBatch([
			{ type: "DeleteRows", sheet, atRow: 1, count: 2 },
			{ type: "ReorderRows", sheet, rowIds: [c, a, b] },
		]);
		expect(values(client, sheet, 5, 2)).toEqual([[3, 30], [1, 10], [2, 20]]);
		expect(client.getFormulaText(sheet, 0, 1)).toBe("=A1*10");
	});

	test("reads sparse row heights and accepts column widths", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 10, 2).id;
		const rowId = rowIdAt(client, sheet, 2);
		const base = client.readViewport(sheet, 0, 1, 0, 1).rows[0]?.height ?? 0;
		expect(base).toBeGreaterThan(0);

		client.applyBatch([
			{ type: "SetRowHeight", sheet, rowId, height: 60.5 },
			{ type: "SetColWidth", sheet, col: 1, width: 200 },
		]);
		const slice = client.readViewport(sheet, 1, 3, 0, 0);
		expect(slice.totalHeight).toBe(base * 9 + 60.5);
		expect(slice.rows.map(({ row, top, height }) => [row, top, height])).toEqual([
			[1, base, base],
			[2, base * 2, 60.5],
			[3, base * 2 + 60.5, base],
		]);

		client.applyBatch([
			{ type: "SetRowHeight", sheet, rowId, height: null },
			{ type: "SetColWidth", sheet, col: 1, width: null },
		]);
		expect(client.readViewport(sheet, 0, 0, 0, 0).totalHeight).toBe(base * 10);
	});

	test("clips viewport rows to the sheet", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 5, 1).id;
		const slice = client.readViewport(sheet, 3, 100, 0, 2);
		expect(slice).toMatchObject({ totalRows: 5, startRow: 3, returnedCols: 2 });
		expect(slice.rows.map((row) => row.row)).toEqual([3, 4]);
		expect(client.readViewport(sheet, 50, 10, 0, 2).rows).toEqual([]);
	});

	test("grows scratch buffers and survives WASM memory growth", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S").id;
		const rows = 20_000;
		const data = BigInt64Array.from({ length: rows * 4 }, (_, index) => BigInt(index));
		client.bulkLoadI64(sheet, rows, 4, data);
		expect(client.getSheetRowCount(sheet)).toBe(rows);

		const slice = client.readViewport(sheet, 0, rows, 0, 4);
		expect(slice.rows).toHaveLength(rows);
		expect(slice.rows.at(-1)?.cells.at(-1)?.value).toBe(rows * 4 - 1);

		const longText = "é".repeat(300_000);
		client.applyBatch([setStr(sheet, 0, 0, longText)]);
		expect(client.getCellDisplay(sheet, 0, 0)).toBe(longText);
		expect(values(client, sheet, 1, 1)).toEqual([[longText]]);
	});

	test("undoes and redoes with dirty notifications", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 2, 2).id;
		client.applyBatch([setInt(sheet, 0, 0, 1), setStr(sheet, 0, 1, "=A1+1")]);
		client.applyBatch([setInt(sheet, 0, 0, 5)]);
		const seen: BloodChangeSet[] = [];
		const unsubscribe = client.subscribe((changes) => seen.push(changes));

		const undone = client.undo();
		expect(positions(undone)).toEqual([`${sheet}:0:0`, `${sheet}:0:1`]);
		expect(values(client, sheet, 1, 2)).toEqual([[1, 2]]);
		expect(positions(client.redo())).toEqual([`${sheet}:0:0`, `${sheet}:0:1`]);
		expect(values(client, sheet, 1, 2)).toEqual([[5, 6]]);
		expect(client.redo()).toBeUndefined();
		expect(seen).toHaveLength(2);

		client.applyBatch([{ type: "DeleteRows", sheet, atRow: 0, count: 1 }]);
		expect(client.undo()?.structuralChanged).toBe(true);
		expect(values(client, sheet, 2, 2)).toEqual([[5, 6], [null, null]]);

		unsubscribe();
		client.undo();
		client.undo();
		expect(client.undo()).toBeUndefined();
		expect(seen).toHaveLength(4);
	});

	test("never repeats a mutation whose change set did not fit", async () => {
		const client = await openClient({ initialOutputBytes: 64 });
		const sheet = client.createSheet("S", 1, 1).id;
		client.applyBatch([setInt(sheet, 0, 0, 1)]);
		// Ten dependents push the change set past both the scratch and the estimate.
		for (let col = 1; col <= 10; col += 1) client.applyBatch([setStr(sheet, 0, col, "=A1")]);
		const before = client.getRevision();
		const changes = client.applyBatch([setInt(sheet, 0, 0, 2)]);
		expect(changes).toMatchObject({ truncated: true, structuralChanged: true });
		expect(client.getRevision()).toBe(before + 1n);
		expect(values(client, sheet, 1, 11)).toEqual([Array(11).fill(2)]);

		// The buffer has grown, so the next change set is exact; one undo is one step.
		expect(client.undo()).toMatchObject({ truncated: false });
		expect(values(client, sheet, 1, 11)).toEqual([Array(11).fill(1)]);
	});

	/** Fruit names in A, quantities in B and prices in C, for rows 1-6. */
	async function openFruit() {
		const client = await openClient();
		const sheet = client.createSheet("Fruit", 6, 4).id;
		const rows: [string, number][] = [
			["Apple", 10], ["Banana", 20], ["apricot", 30], ["Cherry", 40], ["Apple", 50], ["Fig", 60],
		];
		client.applyBatch(rows.flatMap(([name, quantity], row) => [
			setStr(sheet, row, 0, name),
			setInt(sheet, row, 1, quantity),
			setInt(sheet, row, 2, row + 1),
		]));
		return { client, sheet };
	}

	/** Evaluate formulas on a scratch sheet; returns `[formula, value]` for readable diffs. */
	function evaluate(client: BloodEngineWasm, formulas: readonly string[]) {
		const scratch = client.createSheet("Scratch", formulas.length, 1).id;
		client.applyBatch(formulas.map((formula, row) => setStr(scratch, row, 0, formula)));
		const results = values(client, scratch, formulas.length, 1);
		return formulas.map((formula, row) => [formula, results[row]?.[0]]);
	}

	function expectFormulas(client: BloodEngineWasm, cases: [string, unknown][]) {
		expect(evaluate(client, cases.map(([formula]) => formula))).toEqual(cases);
	}

	test("evaluates conditional and error-handling functions", async () => {
		const { client } = await openFruit();
		expectFormulas(client, [
			['=IFERROR(1/0, "safe")', "safe"],
			["=IFERROR(7, 0)", 7],
			['=IFNA(MATCH("kiwi", Fruit!A1:A6, 0), "missing")', "missing"],
			["=IFNA(1/0, 0)", "#DIV/0!"],
			['=IFS(Fruit!B1>10, "big", Fruit!B1=10, "ten", TRUE, "small")', "ten"],
			['=IFS(FALSE, 1)', "#N/A"],
			["=SQRT(-1)", "#NUM!"],
			["=SQRT(16)", 4],
			["=IFERROR(SQRT(-1), -1)", -1],
		]);
	});

	test("evaluates criteria aggregates with comparisons and wildcards", async () => {
		const { client } = await openFruit();
		expectFormulas(client, [
			['=SUMIF(Fruit!B1:B6, ">10")', 200],
			['=SUMIF(Fruit!A1:A6, "*an*", Fruit!B1:B6)', 20],
			['=SUMIFS(Fruit!B1:B6, Fruit!A1:A6, "*ap*", Fruit!B1:B6, ">10")', 80],
			['=COUNTIF(Fruit!B1:B6, ">10")', 5],
			['=COUNTIF(Fruit!A1:A6, "*ap*")', 3],
			['=COUNTIFS(Fruit!A1:A6, "*ap*", Fruit!B1:B6, ">10")', 2],
			['=AVERAGEIF(Fruit!B1:B6, ">10")', 40],
			['=AVERAGEIF(Fruit!A1:A6, "*ap*", Fruit!B1:B6)', 30],
			['=AVERAGEIF(Fruit!A1:A6, "*foo*", Fruit!B1:B6)', "#DIV/0!"],
			["=SUMPRODUCT(Fruit!B1:B6, Fruit!C1:C6)", 910],
		]);
	});

	test("evaluates lookup functions", async () => {
		const { client, sheet } = await openFruit();
		expectFormulas(client, [
			["=INDEX(Fruit!A1:C6, 2, 3)", 2],
			["=INDEX(Fruit!A1:A6, 7)", "#REF!"],
			['=MATCH("CHERRY", Fruit!A1:A6, 0)', 4],
			['=INDEX(Fruit!B1:B6, MATCH("cherry", Fruit!A1:A6, 0))', 40],
			['=VLOOKUP("banana", Fruit!A1:C6, 2, FALSE)', 20],
			['=VLOOKUP("kiwi", Fruit!A1:C6, 2, FALSE)', "#N/A"],
			["=VLOOKUP(35, Fruit!B1:C6, 2, TRUE)", 3],
			['=XLOOKUP("fig", Fruit!A1:A6, Fruit!B1:B6)', 60],
			['=XLOOKUP("kiwi", Fruit!A1:A6, Fruit!B1:B6, "none")', "none"],
			['=XLOOKUP("apple", Fruit!A1:A6, Fruit!B1:B6, "none", 0, -1)', 50],
		]);
		// Lookups are live dependents of the table they search.
		client.applyBatch([setInt(sheet, 3, 1, 41)]);
		const scratch = client.findSheetId("Scratch");
		if (scratch === undefined) throw new Error("scratch sheet is missing");
		expect(client.getCellDisplay(scratch, 3, 0)).toBe("41");
	});

	test("evaluates text and type functions by character, not by byte", async () => {
		const client = await openClient();
		const text = client.createSheet("Text", 3, 1).id;
		client.applyBatch([setStr(text, 0, 0, "café"), setInt(text, 1, 0, 5)]);
		expectFormulas(client, [
			["=LEN(Text!A1)", 4],
			['=LEN("né€😀")', 4],
			["=LEFT(Text!A1, 3)", "caf"],
			["=RIGHT(Text!A1, 1)", "é"],
			['=MID("héllo", 2, 3)', "éll"],
			['=TRIM("  a   b ")', "a b"],
			['=SEARCH("É", Text!A1)', 4],
			['=SEARCH("z", Text!A1)', "#VALUE!"],
			['=SUBSTITUTE("a-b-c", "-", "+")', "a+b+c"],
			['=SUBSTITUTE("a-b-c", "-", "+", 2)', "a-b+c"],
			["=ISBLANK(Text!A3)", true],
			["=ISBLANK(Text!A1)", false],
			["=ISNUMBER(Text!A2)", true],
			["=ISNUMBER(Text!A1)", false],
			["=ISTEXT(Text!A1)", true],
			["=ISTEXT(Text!A2)", false],
			["=ISERROR(1/0)", true],
			["=ISERROR(Text!A2)", false],
		]);
	});

	test("tracks whole-column and whole-row ranges as cells appear", async () => {
		const client = await openClient();
		const data = client.createSheet("Data", 3, 2).id;
		const out = client.createSheet("Out", 3, 1).id;
		client.applyBatch([
			setInt(data, 0, 0, 1), setInt(data, 0, 1, 2),
			setInt(data, 1, 0, 10), setInt(data, 1, 1, 20),
			setInt(data, 2, 0, 100),
			setStr(data, 0, 3, "=SUM(A:A)"),
			setStr(out, 0, 0, "=SUM(Data!A:B)"),
			setStr(out, 1, 0, "=SUM(1:2)"),
			setStr(out, 2, 0, "=SUM(Data!2:3)"),
		]);
		// `=SUM(1:2)` lives in row 2 of its own sheet, so it refers to itself.
		expect(values(client, out, 3, 1)).toEqual([[133], ["#CYCLE!"], [130]]);
		client.applyBatch([setStr(data, 2, 3, "=SUM(1:2)")]);
		expect(client.getCellDisplay(data, 0, 3)).toBe("111");
		expect(client.getCellDisplay(data, 2, 3)).toBe("144");

		// A new row extends the column; a new column extends the row.
		client.applyBatch([setInt(data, 9, 0, 1000), setInt(data, 1, 7, 5)]);
		expect(client.getCellDisplay(data, 0, 3)).toBe("1111");
		expect(client.getCellDisplay(data, 2, 3)).toBe("1149");
		expect(client.getFormulaText(data, 0, 3)).toBe("=SUM(A:A)");
	});

	test("inserts and deletes columns, shifting formulas, with undo and redo", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 1, 4).id;
		const other = client.createSheet("Other", 1, 1).id;
		client.applyBatch([
			setInt(sheet, 0, 0, 1),
			setInt(sheet, 0, 1, 2),
			setStr(sheet, 0, 2, "=A1+$B$1"),
			setStr(sheet, 0, 3, "=SUM(A1:B1)"),
			setStr(other, 0, 0, "=SUM(S!A:B)"),
		]);
		const texts = (...cols: number[]) => cols.map((col) => client.getFormulaText(sheet, 0, col));
		const original = () => {
			expect(values(client, sheet, 1, 4)).toEqual([[1, 2, 3, 3]]);
			expect(texts(2, 3)).toEqual(["=A1+$B$1", "=SUM(A1:B1)"]);
			expect(client.getFormulaText(other, 0, 0)).toBe("=SUM(S!A:B)");
			expect(values(client, other, 1, 1)).toEqual([[3]]);
		};
		const inserted = () => {
			expect(values(client, sheet, 1, 6)).toEqual([[1, null, null, 2, 3, 3]]);
			expect(texts(4, 5)).toEqual(["=A1+$D$1", "=SUM(A1:D1)"]);
			expect(client.getFormulaText(other, 0, 0)).toBe("=SUM(S!A:D)");
		};
		original();

		const changes = client.applyBatch([{ type: "InsertCols", sheet, atCol: 1, count: 2 }]);
		expect(changes.structuralChanged).toBe(true);
		expect(client.readViewport(sheet, 0, 1, 0, 1).totalCols).toBe(6);
		inserted();
		expect(client.undo()?.structuralChanged).toBe(true);
		original();
		expect(client.redo()?.structuralChanged).toBe(true);
		inserted();
		client.undo();

		const deleted = () => {
			expect(texts(1, 2)).toEqual(["=A1+#REF!", "=SUM(A1:A1)"]);
			expect(values(client, sheet, 1, 3)).toEqual([[1, "#REF!", 1]]);
			expect(values(client, other, 1, 1)).toEqual([[1]]);
		};
		client.applyBatch([{ type: "DeleteCols", sheet, atCol: 1, count: 1 }]);
		deleted();
		client.undo();
		original();
		client.redo();
		deleted();
	});

	test("renames sheets, updating formula text in other sheets, and undoes it", async () => {
		const client = await openClient();
		const data = client.createSheet("Data", 1, 1).id;
		const out = client.createSheet("Out", 2, 1).id;
		client.applyBatch([
			setInt(data, 0, 0, 5),
			setStr(out, 0, 0, "=Data!A1*2"),
			setStr(out, 1, 0, "='Größe 1'!A1"),
		]);
		expect(values(client, out, 2, 1)).toEqual([[10], ["#REF!"]]);

		const changes = client.applyBatch([{ type: "RenameSheet", sheet: data, newName: "Größe 1" }]);
		expect(changes.structuralChanged).toBe(true);
		expect(client.findSheetName(data)).toBe("Größe 1");
		expect(client.findSheetId("Data")).toBeUndefined();
		expect(client.getFormulaText(out, 0, 0)).toBe("='Größe 1'!A1*2");
		// The formula that was waiting for the new name now resolves.
		expect(values(client, out, 2, 1)).toEqual([[10], [5]]);

		client.undo();
		expect(client.findSheetName(data)).toBe("Data");
		expect(client.findSheetId("Größe 1")).toBeUndefined();
		expect(client.getFormulaText(out, 0, 0)).toBe("=Data!A1*2");
		expect(values(client, out, 2, 1)).toEqual([[10], ["#REF!"]]);

		// Taken and blank names change nothing.
		const before = client.getRevision();
		client.applyBatch([
			{ type: "RenameSheet", sheet: data, newName: "OUT" },
			{ type: "RenameSheet", sheet: data, newName: " " },
		]);
		expect(client.findSheetName(data)).toBe("Data");
		expect(client.getRevision()).toBe(before);
	});

	test("deletes a sheet, invalidating references and notifying listeners", async () => {
		const client = await openClient();
		const data = client.createSheet("Data", 1, 1).id;
		const out = client.createSheet("Out", 1, 2).id;
		client.applyBatch([
			setInt(data, 0, 0, 5),
			setStr(out, 0, 0, "=Data!A1*2"),
			setStr(out, 0, 1, "=A1+1"),
		]);
		const seen: BloodChangeSet[] = [];
		client.subscribe((changes) => seen.push(changes));

		const changes = client.deleteSheet(data);
		expect(seen).toEqual([changes]);
		expect(changes).toMatchObject({ structuralChanged: true, truncated: false });
		expect(changes.revision).toBe(client.getRevision());
		expect(positions(changes)).toEqual([`${out}:0:0`, `${out}:0:1`]);
		expect(client.findSheetId("Data")).toBeUndefined();
		expect(client.findSheetName(data)).toBeUndefined();
		expect(client.getFormulaText(out, 0, 0)).toBe("=#REF!*2");
		expect(values(client, out, 1, 2)).toEqual([["#REF!", "#REF!"]]);
		expect(client.undo()).toBeUndefined();

		// The name is free again, but old references do not revive.
		expect(client.createSheet("Data", 1, 1).id).not.toBe(data);
		expect(values(client, out, 1, 1)).toEqual([["#REF!"]]);
		seen.length = 0;
		expect(client.deleteSheet(data).structuralChanged).toBe(false);
		expect(seen).toEqual([]);
		expect(() => client.deleteSheet(-1)).toThrow(RangeError);
	});

	test("shifts formula text for autofill without touching the workbook", async () => {
		const client = await openClient({ initialOutputBytes: 1 });
		client.createSheet("Größe 1", 1, 1);
		const before = client.getRevision();
		expect(client.shiftFormulaDelta("=$A$1+B2", 3, 1)).toBe("=$A$1+C5");
		expect(client.shiftFormulaDelta("=$A1+A$1", 2, 1)).toBe("=$A3+B$1");
		expect(client.shiftFormulaDelta("=C5", -4, -2)).toBe("=A1");
		expect(client.shiftFormulaDelta("=A1+B2", -1, 0)).toBe("=#REF!+B1");
		expect(client.shiftFormulaDelta("=A1+B2", 0, -1)).toBe("=#REF!+A2");
		expect(client.shiftFormulaDelta("=A1", -(2 ** 31), 2 ** 31 - 1)).toBe("=#REF!");
		expect(client.shiftFormulaDelta("='Größe 1'!A1", 1, 1)).toBe("='Größe 1'!B2");
		expect(client.shiftFormulaDelta("=1+", 1, 1)).toBe("=1+");
		expect(client.shiftFormulaDelta("plain é", 1, 1)).toBe("plain é");
		expect(client.shiftFormulaDelta("", 1, 1)).toBe("");
		// The result outgrows the output scratch, which starts at its minimum.
		const long = (row: number) => `=${Array(200).fill(`A${row}`).join("+")}`;
		expect(client.shiftFormulaDelta(long(1), 1, 0)).toBe(long(2));
		expect(client.getRevision()).toBe(before);

		for (const delta of [0.5, Number.NaN, 2 ** 31, -(2 ** 31) - 1]) {
			expect(() => client.shiftFormulaDelta("=A1", delta, 0)).toThrow(RangeError);
			expect(() => client.shiftFormulaDelta("=A1", 0, delta)).toThrow(RangeError);
		}
	});

	test("undoes and redoes a compound batch as one step", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 2, 2).id;
		client.applyBatch([setInt(sheet, 0, 0, 1), setStr(sheet, 1, 0, "=A1*10")]);
		client.applyBatch([
			setInt(sheet, 0, 0, 2),
			{ type: "InsertRows", sheet, atRow: 1, count: 1 },
			setInt(sheet, 1, 0, 99),
		]);
		const after = [[2], [99], [20]];
		expect(values(client, sheet, 5, 1)).toEqual(after);

		expect(client.undo()?.structuralChanged).toBe(true);
		expect(values(client, sheet, 5, 1)).toEqual([[1], [10]]);
		client.redo();
		expect(values(client, sheet, 5, 1)).toEqual(after);

		// One undo per batch: the compound one, then the initial one.
		client.undo();
		client.undo();
		expect(values(client, sheet, 5, 1)).toEqual([[null], [null]]);
		expect(client.undo()).toBeUndefined();
	});

	test("preserves the text of an invalid formula through structural edits", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 1, 1).id;
		client.applyBatch([setStr(sheet, 0, 0, "=1+")]);
		expect(client.getFormulaText(sheet, 0, 0)).toBe("=1+");
		expect(values(client, sheet, 1, 1)).toEqual([["#PARSE!"]]);
		client.applyBatch([
			{ type: "InsertRows", sheet, atRow: 0, count: 1 },
			{ type: "InsertCols", sheet, atCol: 0, count: 1 },
		]);
		expect(client.getFormulaText(sheet, 1, 1)).toBe("=1+");
		client.applyBatch([setInt(sheet, 1, 1, 3)]);
		client.undo();
		expect(client.getFormulaText(sheet, 1, 1)).toBe("=1+");
	});

	test("resolves formulas once the sheet they name is created", async () => {
		const client = await openClient();
		const sheet = client.createSheet("S", 1, 2).id;
		client.applyBatch([setStr(sheet, 0, 0, "=Later!A1"), setStr(sheet, 0, 1, "=A1+1")]);
		expect(values(client, sheet, 1, 2)).toEqual([["#REF!", "#REF!"]]);
		expect(client.getFormulaText(sheet, 0, 0)).toBe("=Later!A1");

		const later = client.createSheet("Later", 1, 1).id;
		expect(values(client, sheet, 1, 2)).toEqual([[null, 1]]);
		client.applyBatch([setInt(later, 0, 0, 7)]);
		expect(values(client, sheet, 1, 2)).toEqual([[7, 8]]);
	});

	test("recalculates existing formulas after a bulk load", async () => {
		const client = await openClient();
		const data = client.createSheet("Data", 2, 2).id;
		const out = client.createSheet("Out", 1, 2).id;
		client.applyBatch([
			setStr(out, 0, 0, "=SUM(Data!A1:B2)"),
			setStr(out, 0, 1, "=A1*2"),
		]);
		expect(values(client, out, 1, 2)).toEqual([[0, 0]]);
		client.bulkLoadI64(data, 2, 2, BigInt64Array.of(1n, 2n, 3n, 4n));
		expect(values(client, out, 1, 2)).toEqual([[10, 20]]);
		client.bulkLoadI64(data, 1, 2, BigInt64Array.of(10n, 20n));
		expect(values(client, out, 1, 2)).toEqual([[37, 74]]);
	});

	test("rejects use after dispose", async () => {
		const client = await openClient();
		client.dispose();
		client.dispose();
		expect(() => client.getRevision()).toThrow(BloodWasmCallError);
	});
});

integration("Blood FormulaEngine conformance", () => {
	async function openEngine() {
		const client = await openClient();
		const engine = createBloodFormulaEngine(client);
		cleanups.push(() => engine.dispose());
		const batches: number[] = [];
		const applyBatch = client.applyBatch;
		client.applyBatch = (commands) => {
			batches.push(commands.length);
			return applyBatch(commands);
		};
		const emitted: (readonly FormulaEngineAddress[] | undefined)[] = [];
		const sheet = engine.createSheet("Sheet1").id;
		engine.subscribe((changes) => emitted.push(changes));
		return { client, engine, sheet, batches, emitted };
	}

	test("evaluates typed scalar, boolean, formula, and error values", async () => {
		const { engine, sheet } = await openEngine();
		const cells = [[21, "=A1*2", "text"], [true, "=1/0", -1.5], [null, null, null]];
		engine.replaceSheet(sheet, cells);
		expect(engine.getCellValue({ sheet, row: 0, col: 0 })).toBe(21);
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(42);
		expect(engine.getCellValue({ sheet, row: 1, col: 0 })).toBe(true);
		expect(engine.getCellValue({ sheet, row: 1, col: 1 })).toBe("#DIV/0!");
		expect(engine.getCellValue({ sheet, row: 50, col: 50 })).toBeNull();
		expect(engine.serializeSheet(sheet)).toEqual(cells);
	});

	test("coalesces a transaction into one batch and one exact notification", async () => {
		const { engine, sheet, batches, emitted } = await openEngine();
		const result = engine.transaction(() => {
			engine.setCell({ sheet, row: 0, col: 0 }, 10);
			engine.transaction(() => engine.setCell({ sheet, row: 0, col: 1 }, "=A1+5"));
			engine.setCell({ sheet, row: 5, col: 0 }, 1);
			return "done";
		});
		expect(result).toBe("done");
		expect(batches).toEqual([3]);
		expect(emitted).toEqual([[
			{ sheet, row: 0, col: 0 }, { sheet, row: 0, col: 1 }, { sheet, row: 5, col: 0 },
		]]);
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(15);

		engine.setCell({ sheet, row: 0, col: 0 }, 20);
		expect(emitted[1]).toEqual([{ sheet, row: 0, col: 0 }, { sheet, row: 0, col: 1 }]);

		engine.transaction(() => {});
		expect(batches).toHaveLength(2);
		expect(emitted).toHaveLength(2);
	});

	test("reads its own writes inside a transaction and still notifies once", async () => {
		const { engine, sheet, emitted } = await openEngine();
		engine.transaction(() => {
			engine.setCell({ sheet, row: 0, col: 0 }, 2);
			engine.setCell({ sheet, row: 0, col: 1 }, "=A1*2");
			expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(4);
			engine.setCell({ sheet, row: 0, col: 0 }, 3);
		});
		expect(emitted).toEqual([[{ sheet, row: 0, col: 0 }, { sheet, row: 0, col: 1 }]]);
	});

	test("commits earlier writes and rethrows when a transaction throws", async () => {
		const { engine, sheet, emitted } = await openEngine();
		expect(() => engine.transaction(() => {
			engine.setCell({ sheet, row: 0, col: 0 }, 1);
			throw new Error("boom");
		})).toThrow("boom");
		expect(engine.getCellValue({ sheet, row: 0, col: 0 })).toBe(1);
		expect(emitted).toHaveLength(1);
	});

	test("supports cross-sheet formulas and reference formatting", async () => {
		const { engine, sheet } = await openEngine();
		engine.replaceSheet(sheet, [[7]]);
		const summary = engine.createSheet("Sales Summary");
		engine.replaceSheet(summary.id, [["=Sheet1!A1*3"]]);
		expect(engine.getCellValue({ sheet: summary.id, row: 0, col: 0 })).toBe(21);
		const range = {
			start: { sheet: summary.id, row: 0, col: 0 },
			end: { sheet: summary.id, row: 1, col: 27 },
		};
		expect(engine.formatRange(range, sheet)).toBe("'Sales Summary'!A1:AB2");
		expect(engine.formatRange(range, summary.id)).toBe("A1:AB2");
		engine.setCell({ sheet, row: 0, col: 0 }, 8);
		expect(engine.getCellValue({ sheet: summary.id, row: 0, col: 0 })).toBe(24);
	});

	test("replaces content without breaking references to removed rows", async () => {
		const { engine, sheet } = await openEngine();
		engine.replaceSheet(sheet, [[1, 2], [3, 4], [5, 6]]);
		const other = engine.createSheet("Other").id;
		engine.setCell({ sheet: other, row: 0, col: 0 }, "=SUM(Sheet1!A1:A3)");
		engine.replaceSheet(sheet, [[10]]);
		expect(engine.serializeSheet(sheet)).toEqual([[10]]);
		expect(engine.getCellValue({ sheet: other, row: 0, col: 0 })).toBe(10);
		expect(engine.serializeSheet(other)).toEqual([["=SUM(Sheet1!A1:A3)"]]);

		// The blanked rows stay hidden through later structural edits.
		engine.insertRows(sheet, 1, 1);
		engine.setCell({ sheet, row: 1, col: 0 }, 20);
		expect(engine.canReorderRows(sheet, [1, 0])).toBe(true);
		engine.reorderRows(sheet, [1, 0]);
		expect(engine.serializeSheet(sheet)).toEqual([[20], [10]]);
	});

	test("inserts, deletes, and reorders rows while preserving formulas", async () => {
		const { engine, sheet, emitted } = await openEngine();
		engine.replaceSheet(sheet, [[1, "=A1*10"], [2, "=A2*10"], [3, "=A3*10"]]);
		emitted.length = 0;
		engine.insertRows(sheet, 1, 1);
		expect(emitted).toEqual([undefined]);
		expect(engine.serializeSheet(sheet)).toEqual([
			[1, "=A1*10"], [null, null], [2, "=A3*10"], [3, "=A4*10"],
		]);
		engine.deleteRows(sheet, 1, 1);
		engine.reorderRows(sheet, [2, 0, 1]);
		expect(engine.serializeSheet(sheet)).toEqual([[3, "=A1*10"], [1, "=A2*10"], [2, "=A3*10"]]);
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(30);

		expect(engine.canDeleteRows(sheet, 2, 2)).toBe(false);
		expect(engine.canReorderRows(sheet, [0, 0, 1])).toBe(false);
		expect(engine.canInsertRows(99, 0, 1)).toBe(false);
		expect(() => engine.deleteRows(sheet, 2, 2)).toThrow();
	});

	test("batches structural edits and pads insertions past the end", async () => {
		const { engine, sheet, batches } = await openEngine();
		engine.replaceSheet(sheet, [[1], [2]]);
		batches.length = 0;
		engine.transaction(() => {
			engine.insertRows(sheet, 4, 1);
			engine.setCell({ sheet, row: 4, col: 0 }, 5);
			engine.deleteRows(sheet, 0, 1);
		});
		expect(batches).toHaveLength(1);
		expect(engine.serializeSheet(sheet)).toEqual([[2], [null], [null], [5]]);

		// Reordering needs the ids of rows the queue creates, so it sends the queue first.
		engine.transaction(() => {
			engine.insertRows(sheet, 0, 1);
			engine.reorderRows(sheet, [4, 1, 2, 3, 0]);
		});
		expect(engine.serializeSheet(sheet)).toEqual([[5], [2], [null], [null], [null]]);
	});

	test("observes changes made directly on the client", async () => {
		const { engine, client, sheet, emitted } = await openEngine();
		engine.replaceSheet(sheet, [[1, "=A1"]]);
		emitted.length = 0;
		client.applyBatch([setInt(sheet, 0, 2, 9)]);
		expect(emitted).toEqual([[{ sheet, row: 0, col: 2 }]]);
		expect(engine.serializeSheet(sheet)).toEqual([[1, "=A1", 9]]);
		client.applyBatch([{ type: "InsertRows", sheet, atRow: 0, count: 1 }]);
		expect(emitted[1]).toBeUndefined();
		expect(engine.serializeSheet(sheet)).toEqual([[null, null, null], [1, "=A2", 9]]);
	});
});

integration("SolidJS viewport bridge", () => {
	/** Run `read` in an effect and count how often it re-runs after the first time. */
	function observe(read: () => unknown) {
		const probe = { runs: 0, last: undefined as unknown, dispose: () => {} };
		createRoot((dispose) => {
			probe.dispose = dispose;
			createEffect(read, (value) => {
				probe.runs += 1;
				probe.last = value;
			});
		});
		flush();
		probe.runs = 0;
		cleanups.push(() => probe.dispose());
		return probe;
	}

	async function openBridge(options?: CreateBloodEngineOptions) {
		const client = await openClient(options);
		const sheet = client.createSheet("Data", 100, 3).id;
		const other = client.createSheet("Other", 100, 1).id;
		client.applyBatch([
			setInt(sheet, 0, 0, 1),
			setStr(sheet, 10, 0, "=A1*2"),
			setInt(sheet, 50, 0, 50),
		]);
		const bridge = createBloodViewportBridge(client, sheet);
		cleanups.push(() => bridge.dispose());
		const rowValue = (row: number) => () => bridge.readViewport(row, 1, 0, 1).rows[0]?.cells[0]?.value;
		return { client, bridge, sheet, other, rowValue };
	}

	test("notifies the edited row and its dependents, not unrelated rows", async () => {
		const { bridge, sheet, rowValue } = await openBridge();
		const row0 = observe(rowValue(0));
		const row10 = observe(rowValue(10));
		const row50 = observe(rowValue(50));
		const structure = observe(bridge.structuralRevision);
		const revision = observe(bridge.revision);
		const runs = () => [row0, row10, row50, structure, revision].map((probe) => probe.runs);

		bridge.applyBatch([setInt(sheet, 0, 0, 7)]);
		flush();
		expect(runs()).toEqual([1, 1, 0, 0, 1]);
		expect([row0.last, row10.last, row50.last]).toEqual([7, 14, 50]);

		bridge.undo();
		flush();
		expect(runs()).toEqual([2, 2, 0, 0, 2]);
		expect([row0.last, row10.last]).toEqual([1, 2]);

		bridge.redo();
		flush();
		expect(runs()).toEqual([3, 3, 0, 0, 3]);
		expect([row0.last, row10.last]).toEqual([7, 14]);
	});

	test("coalesces several batches into one effect run", async () => {
		const { bridge, sheet, rowValue } = await openBridge();
		const row0 = observe(rowValue(0));
		bridge.applyBatch([setInt(sheet, 0, 0, 2)]);
		bridge.applyBatch([setInt(sheet, 0, 0, 3)]);
		flush();
		expect(row0).toMatchObject({ runs: 1, last: 3 });
	});

	test("ignores the same row id on another sheet", async () => {
		const { client, bridge, sheet, other } = await openBridge();
		const rowId = rowIdAt(client, sheet, 0);
		expect(rowIdAt(client, other, 0)).toBe(rowId);
		const row0 = observe(() => bridge.rowRevision(rowId));
		client.applyBatch([setInt(other, 0, 0, 1)]);
		flush();
		expect(row0.runs).toBe(0);
	});

	test("re-reads positions on structural edits but keeps row signals on ids", async () => {
		const { client, bridge, sheet, rowValue } = await openBridge();
		const rowId = rowIdAt(client, sheet, 50);
		const atPosition = observe(rowValue(50));
		const byId = observe(() => bridge.rowRevision(rowId));

		bridge.applyBatch([{ type: "InsertRows", sheet, atRow: 20, count: 1 }]);
		flush();
		expect(atPosition).toMatchObject({ runs: 1, last: null });
		expect(byId.runs).toBe(0);

		bridge.applyBatch([setInt(sheet, 51, 0, 51)]);
		flush();
		expect(byId.runs).toBe(1);
		expect(atPosition.runs).toBe(1);
	});

	test("refreshes every observed row when the dirty list is unavailable", async () => {
		const { client, bridge, sheet, rowValue } = await openBridge();
		const row50 = observe(rowValue(50));
		const rowId = rowIdAt(client, sheet, 50);
		const byId = observe(() => bridge.rowRevision(rowId));
		client.bulkLoadI64(sheet, 51, 1, new BigInt64Array(51).fill(4n));
		flush();
		expect(row50).toMatchObject({ runs: 1, last: 4 });
		expect(byId.runs).toBe(1);
	});

	test("shares one client with the FormulaEngine adapter and stops after dispose", async () => {
		const { client, bridge, sheet, rowValue } = await openBridge();
		const engine = createBloodFormulaEngine(client);
		cleanups.push(() => engine.dispose());
		const row10 = observe(rowValue(10));
		engine.setCell({ sheet, row: 0, col: 0 }, 100);
		flush();
		expect(row10).toMatchObject({ runs: 1, last: 200 });

		bridge.dispose();
		engine.setCell({ sheet, row: 0, col: 0 }, 1);
		flush();
		expect(row10.runs).toBe(1);
	});
});
