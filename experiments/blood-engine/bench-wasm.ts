import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createBloodEngineWasm } from "./ts/blood-wasm-client";
import type { BloodCommand } from "./ts/binary-protocol";

const ROWS = 50_000;
const COLS = 6;
const FORMULA_ROWS = 1_000;

function ms(ns: number): number {
	return ns / 1e6;
}

function timeMs(fn: () => void): number {
	const t0 = Bun.nanoseconds();
	fn();
	return ms(Bun.nanoseconds() - t0);
}

async function benchV1Json(mod: WebAssembly.Module) {
	const instance = await WebAssembly.instantiate(mod, {});
	const e = instance.exports as Record<string, any>;
	if (typeof e.__wasm_call_ctors === "function") e.__wasm_call_ctors();

	const mem = e.memory as WebAssembly.Memory;
	const alloc = (size: number, align = 16): number => {
		const p = e.blood_alloc(size, align) >>> 0;
		if (p === 0) throw new Error(`blood_alloc(${size}, ${align}) failed`);
		return p;
	};
	const free = (p: number, size: number) => e.blood_free(p, size);

	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const strBufCap = 4096;
	const strBufPtr = alloc(strBufCap, 16);
	const outBufCap = 64 * 1024;
	const outBufPtr = alloc(outBufCap, 16);

	const writeUtf8 = (s: string): [number, number] => {
		const bytes = enc.encode(s);
		new Uint8Array(mem.buffer, strBufPtr, bytes.length).set(bytes);
		return [strBufPtr, bytes.length];
	};
	const readOutUtf8 = (len: number): string => {
		if (len < 0) throw new Error(`WASM read failed: ${len}`);
		return dec.decode(new Uint8Array(mem.buffer, outBufPtr, len));
	};

	const wb = e.ps_workbook_new() as bigint;
	const [dataPtr, dataLen] = writeUtf8("Data");
	const sData = e.ps_create_sheet(wb, dataPtr, dataLen, ROWS, COLS) as number;
	const [sumPtr, sumLen] = writeUtf8("Summary");
	const sSum = e.ps_create_sheet(wb, sumPtr, sumLen, 10, 4) as number;

	const flatCount = ROWS * 4;
	const flatByteLen = flatCount * 8;
	const flatPtr = alloc(flatByteLen, 8);
	{
		const view = new BigInt64Array(mem.buffer, flatPtr, flatCount);
		for (let r = 0; r < ROWS; r++) {
			const base = r * 4;
			view[base] = BigInt(r + 1);
			view[base + 1] = BigInt((r % 100) + 1);
			view[base + 2] = BigInt((r * 3) % 997);
			view[base + 3] = 10n;
		}
	}
	const bulkLoadMs = timeMs(() => {
		e.ps_bulk_load_i64_flat(wb, sData, ROWS, 4, flatPtr, flatCount);
	});
	free(flatPtr, flatByteLen);

	const rowIds = new BigUint64Array(ROWS);
	for (let r = 0; r < ROWS; r++) rowIds[r] = e.ps_get_row_id(wb, sData, r) as bigint;
	for (let i = 0; i < 200; i++) e.ps_set_row_height(wb, sData, rowIds[i * 250]!, 44.0);

	let lookupSum = 0;
	const lookupMs = timeMs(() => {
		for (let r = 0; r < ROWS; r++) lookupSum += e.ps_get_physical_row(wb, sData, rowIds[r]!) as number;
	});
	if (lookupSum !== (ROWS * (ROWS - 1)) / 2) throw new Error("lookup mismatch");

	const setStr = (sheet: number, row: number, col: number, s: string) => {
		const [p, len] = writeUtf8(s);
		e.ps_set_cell_str(wb, sheet, row, col, p, len);
	};
	const formulaSetupMs = timeMs(() => {
		for (let r = 0; r < FORMULA_ROWS; r++) setStr(sData, r, 4, `=A${r + 1}+B${r + 1}*2`);
		setStr(sSum, 0, 0, "=SUM(Data!A1:A50000)");
		setStr(sSum, 1, 0, "=AVERAGE(Data!A1:A50000)");
		setStr(sSum, 2, 0, "=MIN(Data!A1:A50000)");
		setStr(sSum, 3, 0, "=MAX(Data!A1:A50000)");
		setStr(sSum, 4, 0, "=SUM(Data!E1:E1000)");
	});

	const incLocalMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) e.ps_set_cell_i64(wb, sData, 10, 1, BigInt(iter + 50));
	});
	const inc50kMs = timeMs(() => {
		for (let iter = 0; iter < 20; iter++) e.ps_set_cell_i64(wb, sData, 10, 0, BigInt(iter + 100));
	});

	e.ps_read_viewport_json(wb, sData, 25000, 50, 0, 5, outBufPtr, outBufCap);
	let vpRows = 0;
	const vpMs = timeMs(() => {
		for (let iter = 0; iter < 1000; iter++) {
			const start = (iter * 37) % 49900;
			const len = e.ps_read_viewport_json(wb, sData, start, 50, 0, 5, outBufPtr, outBufCap) as number;
			vpRows += JSON.parse(readOutUtf8(len)).rows.length;
		}
	});
	if (vpRows !== 50000) throw new Error("vpRows mismatch");

	const insertRowMs = timeMs(() => e.ps_insert_rows(wb, sData, 500, 1));
	const undoInsertMs = timeMs(() => e.ps_undo(wb));
	const deleteRowMs = timeMs(() => e.ps_delete_rows(wb, sData, 500, 1));
	const undoDeleteMs = timeMs(() => e.ps_undo(wb));

	const revByteLen = ROWS * 8;
	const revPtr = alloc(revByteLen, 8);
	{
		const view = new BigUint64Array(mem.buffer, revPtr, ROWS);
		for (let i = 0; i < ROWS; i++) view[i] = rowIds[ROWS - 1 - i]!;
	}
	const reorder50kMs = timeMs(() => e.ps_reorder_rows(wb, sData, revPtr, ROWS));
	free(revPtr, revByteLen);
	const undoReorder50kMs = timeMs(() => e.ps_undo(wb));

	const editUrMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			e.ps_set_cell_i64(wb, sData, 10, 1, BigInt(iter));
			e.ps_undo(wb);
			e.ps_redo(wb);
		}
	});

	e.ps_workbook_free(wb);
	free(strBufPtr, strBufCap);
	free(outBufPtr, outBufCap);

	return {
		name: "Blood WASM v1 (JSON / per-cell)",
		bulkLoadMs,
		rowIdLookupUs: (lookupMs * 1000) / ROWS,
		formulaSetupMs,
		incEditLocalUs: (incLocalMs * 1000) / 100,
		incEdit50kUs: (inc50kMs * 1000) / 20,
		viewportReadUs: (vpMs * 1000) / 1000,
		insertRowMs,
		undoInsertMs,
		deleteRowMs,
		undoDeleteMs,
		reorder50kMs,
		undoReorder50kMs,
		editUndoRedoUs: (editUrMs * 1000) / 100,
	};
}

async function benchV2Binary(mod: WebAssembly.Module) {
	const client = await createBloodEngineWasm(mod);
	const sData = client.createSheet("Data", ROWS, COLS).id;
	const sSum = client.createSheet("Summary", 10, 4).id;

	const flat = new BigInt64Array(ROWS * 4);
	for (let r = 0; r < ROWS; r++) {
		const base = r * 4;
		flat[base] = BigInt(r + 1);
		flat[base + 1] = BigInt((r % 100) + 1);
		flat[base + 2] = BigInt((r * 3) % 997);
		flat[base + 3] = 10n;
	}

	const bulkLoadMs = timeMs(() => {
		client.bulkLoadI64(sData, ROWS, 4, flat);
	});

	const rowIds = new BigUint64Array(ROWS);
	for (let r = 0; r < ROWS; r++) rowIds[r] = client.getRowId(sData, r)!;

	// Apply all 200 row-height overrides in ONE binary batch!
	const heightCmds: BloodCommand[] = [];
	for (let i = 0; i < 200; i++) {
		heightCmds.push({ type: "SetRowHeight", sheet: sData, rowId: rowIds[i * 250]!, height: 44.0 });
	}
	client.applyBatch(heightCmds);

	let lookupSum = 0;
	const lookupMs = timeMs(() => {
		for (let r = 0; r < ROWS; r++) lookupSum += client.getPhysicalRow(sData, rowIds[r]!) ?? 0;
	});
	if (lookupSum !== (ROWS * (ROWS - 1)) / 2) throw new Error("lookup mismatch");

	// Setup all 1,005 formulas in ONE binary batch call!
	const formulaCmds: BloodCommand[] = [];
	for (let r = 0; r < FORMULA_ROWS; r++) {
		formulaCmds.push({ type: "SetCellStr", sheet: sData, row: r, col: 4, value: `=A${r + 1}+B${r + 1}*2` });
	}
	formulaCmds.push(
		{ type: "SetCellStr", sheet: sSum, row: 0, col: 0, value: "=SUM(Data!A1:A50000)" },
		{ type: "SetCellStr", sheet: sSum, row: 1, col: 0, value: "=AVERAGE(Data!A1:A50000)" },
		{ type: "SetCellStr", sheet: sSum, row: 2, col: 0, value: "=MIN(Data!A1:A50000)" },
		{ type: "SetCellStr", sheet: sSum, row: 3, col: 0, value: "=MAX(Data!A1:A50000)" },
		{ type: "SetCellStr", sheet: sSum, row: 4, col: 0, value: "=SUM(Data!E1:E1000)" },
	);
	const formulaSetupMs = timeMs(() => {
		const cs = client.applyBatch(formulaCmds);
		if (cs.dirtyCells.length < 1005) throw new Error(`unexpected dirtyCells: ${cs.dirtyCells.length}`);
	});

	if (client.getCellDisplay(sSum, 0, 0) !== "1250025000") {
		throw new Error(`v2 unexpected SUM: ${client.getCellDisplay(sSum, 0, 0)}`);
	}

	const incLocalMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			client.applyBatch([{ type: "SetCellI64", sheet: sData, row: 10, col: 1, value: iter + 50 }]);
		}
	});
	const inc50kMs = timeMs(() => {
		for (let iter = 0; iter < 20; iter++) {
			client.applyBatch([{ type: "SetCellI64", sheet: sData, row: 10, col: 0, value: iter + 100 }]);
		}
	});

	// Warm metrics + JIT
	client.readViewport(sData, 25000, 50, 0, 5);
	let vpRows = 0;
	const vpMs = timeMs(() => {
		for (let iter = 0; iter < 1000; iter++) {
			const start = (iter * 37) % 49900;
			const vp = client.readViewport(sData, start, 50, 0, 5);
			vpRows += vp.rows.length;
		}
	});
	if (vpRows !== 50000) throw new Error("vpRows mismatch");

	const insertRowMs = timeMs(() => {
		client.applyBatch([{ type: "InsertRows", sheet: sData, atRow: 500, count: 1 }]);
	});
	const undoInsertMs = timeMs(() => {
		client.undo();
	});
	const deleteRowMs = timeMs(() => {
		client.applyBatch([{ type: "DeleteRows", sheet: sData, atRow: 500, count: 1 }]);
	});
	const undoDeleteMs = timeMs(() => {
		client.undo();
	});

	const revOrder = new BigUint64Array(ROWS);
	for (let i = 0; i < ROWS; i++) revOrder[i] = rowIds[ROWS - 1 - i]!;
	const reorder50kMs = timeMs(() => {
		client.applyBatch([{ type: "ReorderRows", sheet: sData, rowIds: revOrder }]);
	});
	const undoReorder50kMs = timeMs(() => {
		client.undo();
	});

	const editUrMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			client.applyBatch([{ type: "SetCellI64", sheet: sData, row: 10, col: 1, value: iter }]);
			client.undo();
			client.redo();
		}
	});

	client.dispose();

	return {
		name: "Blood WASM v2 (Binary ABI + TS Client)",
		bulkLoadMs,
		rowIdLookupUs: (lookupMs * 1000) / ROWS,
		formulaSetupMs,
		incEditLocalUs: (incLocalMs * 1000) / 100,
		incEdit50kUs: (inc50kMs * 1000) / 20,
		viewportReadUs: (vpMs * 1000) / 1000,
		insertRowMs,
		undoInsertMs,
		deleteRowMs,
		undoDeleteMs,
		reorder50kMs,
		undoReorder50kMs,
		editUndoRedoUs: (editUrMs * 1000) / 100,
	};
}

async function main() {
	const wasmBytes = await readFile(resolve(import.meta.dir, "out/ps_engine.wasm"));
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	console.log(`ps_engine.wasm: ${wasmBytes.byteLength} B raw | ${Bun.gzipSync(wasmBytes).byteLength} B gzip | ${imports.length} host imports\n`);

	const v1 = await benchV1Json(mod);
	const v2 = await benchV2Binary(mod);

	console.log("=== BLOOD WASM v1 (JSON/per-cell) vs v2 (Binary ABI + TS Client) ===");
	console.log(JSON.stringify({ v1, v2 }, null, 2));
}

await main();
