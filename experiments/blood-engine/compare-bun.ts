import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { HyperFormula } from "../../packages/spreadsheets/node_modules/hyperformula";
import { createIronCalcFormulaEngine } from "../../packages/peculiar-sheets-ironcalc/src/index";
import { physicalRow, visualRow, columnIdx, type RowId } from "../../packages/spreadsheets/src/core/brands";
import { createSheetStore } from "../../packages/spreadsheets/src/core/state";
import { emptySelection } from "../../packages/spreadsheets/src/core/selection";
import { buildRowMetrics } from "../../packages/spreadsheets/src/grid/rowMetrics";
import { adaptHyperFormula } from "../../packages/spreadsheets/src/workbook/formula-engine";
import type { CellValue, ColumnDef } from "../../packages/spreadsheets/src/types";

const ROWS = 50_000;
const COLS = 6;
const FORMULA_ROWS = 1_000;

function ms(ns: number): number {
	return ns / 1e6;
}

function fmtMs(valMs: number | string): string {
	if (typeof valMs === "string") return valMs;
	if (valMs < 1) return `${(valMs * 1000).toFixed(2)} us`;
	return `${valMs.toFixed(2)} ms`;
}

function timeMs(fn: () => void): number {
	const t0 = Bun.nanoseconds();
	fn();
	return ms(Bun.nanoseconds() - t0);
}

function makeColumns(): ColumnDef[] {
	return Array.from({ length: COLS }, (_, i) => ({
		id: `c${i}`,
		header: String.fromCharCode(65 + i),
		width: 120,
	}));
}

function makeInitialMatrix(): CellValue[][] {
	const data: CellValue[][] = new Array(ROWS);
	for (let r = 0; r < ROWS; r++) {
		data[r] = [r + 1, (r % 100) + 1, (r * 3) % 997, 10, null, null];
	}
	return data;
}

interface BenchResult {
	name: string;
	bulkLoadMs: number | string;
	rowIdLookupUs: number | string;
	formulaSetupMs: number | string;
	incEditLocalUs: number | string;
	incEdit50kUs: number | string;
	viewportReadUs: number | string;
	insertRowMs: number | string;
	undoInsertMs: number | string;
	deleteRowMs: number | string;
	undoDeleteMs: number | string;
	reorder50kMs: number | string;
	undoReorder50kMs: number | string;
	editUndoRedoUs: number | string;
}

// ── 1. Existing peculiar-sheets Core Only (SheetStore + buildRowMetrics) ────

function benchCoreOnly(): BenchResult {
	const cols = makeColumns();
	const initial = makeInitialMatrix();

	let store!: ReturnType<typeof createSheetStore>;
	const bulkLoadMs = timeMs(() => {
		store = createSheetStore(initial, cols);
	});

	// Sparse row height overrides (200 overrides)
	const ids = store.rowIds();
	const overrides = new Map<number, number>();
	for (let i = 0; i < 200; i++) {
		const r = i * 250;
		store.setRowHeight(ids[r]!, 44);
		overrides.set(r, 44);
	}

	// RowId lookup: SheetStore.getPhysicalRowForRowId uses rowIds().indexOf(id) which is O(N).
	// Measure 1,000 lookups spanning 0..49,999 and report us/op.
	const lookupSamples = 1_000;
	let lookupSum = 0;
	const lookupMs = timeMs(() => {
		for (let i = 0; i < lookupSamples; i++) {
			const target = ids[(i * 49) % ROWS]!;
			lookupSum += Number(store.getPhysicalRowForRowId(target) ?? 0);
		}
	});
	if (lookupSum < 0) throw new Error("unreachable");

	// Seed 1,000 formula strings in col 4 so structural insert/delete runs regex shifting
	const formulaSetupMs = timeMs(() => {
		const muts = [];
		for (let r = 0; r < FORMULA_ROWS; r++) {
			muts.push({ row: physicalRow(r), col: 4, value: `=A${r + 1}+B${r + 1}*2` });
		}
		store.setCells(muts);
	});

	// Single cell edits (no formula eval in core-only)
	const incLocalMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			store.setCell(physicalRow(10), 1, iter + 50);
		}
	});

	// Viewport slice read (50 x 5 + buildRowMetrics)
	const metrics = buildRowMetrics(store.rowCount(), 28, overrides);
	let vpCells = 0;
	const vpMs = timeMs(() => {
		for (let iter = 0; iter < 1000; iter++) {
			const start = (iter * 37) % 49900;
			for (let r = start; r < start + 50; r++) {
				const top = metrics.getRowTop(visualRow(r));
				const h = metrics.getRowHeight(visualRow(r));
				if (top + h < 0) throw new Error("unreachable");
				for (let c = 0; c < 5; c++) {
					const v = store.getCellValue(physicalRow(r), columnIdx(c));
					if (v !== undefined) vpCells++;
				}
			}
		}
	});
	if (vpCells === 0) throw new Error("unreachable");

	const sel = emptySelection();

	// Structural insertRows(500, 1) + pushRowOperation + undo
	const insertRowMs = timeMs(() => {
		store.insertRows(physicalRow(500), 1);
		store.pushRowOperation({ type: "insertRows", atIndex: 500, count: 1 }, sel, sel);
	});
	const undoInsertMs = timeMs(() => {
		store.undo();
	});

	// Structural deleteRows(500, 1) + pushRowOperation + undo
	// Note: peculiar-sheets captures removedData (and optionally previousCells when formulas shift)
	const deleteRowMs = timeMs(() => {
		const removed = store.deleteRows(physicalRow(500), 1);
		store.pushRowOperation({ type: "deleteRows", atIndex: 500, count: 1, removedData: removed }, sel, sel);
	});
	const undoDeleteMs = timeMs(() => {
		store.undo();
	});

	// Full 50,000-row reorder (reverse) + undo
	const oldOrder = [...store.rowIds()];
	const revOrder = [...oldOrder].reverse();
	const reorder50kMs = timeMs(() => {
		store.reorderRows(revOrder);
		store.pushRowReorder({ columnId: "c0", direction: "desc", oldOrder, newOrder: revOrder }, sel, sel);
	});
	const undoReorder50kMs = timeMs(() => {
		store.undo();
	});

	// Edit + Undo + Redo (100x)
	const editUrMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			const oldVal = store.getCellValue(physicalRow(10), columnIdx(1)) ?? null;
			store.setCell(physicalRow(10), 1, iter);
			store.pushMutations(
				[{
					address: { row: physicalRow(10), col: columnIdx(1) },
					columnId: "c1",
					oldValue: oldVal,
					newValue: iter,
					source: "user",
				}],
				sel,
				sel,
			);
			store.undo();
			store.redo();
		}
	});

	return {
		name: "peculiar-sheets Core only (TS)",
		bulkLoadMs,
		rowIdLookupUs: (lookupMs * 1000) / lookupSamples,
		formulaSetupMs: `${formulaSetupMs.toFixed(2)} ms (strings only)`,
		incEditLocalUs: (incLocalMs * 1000) / 100,
		incEdit50kUs: "N/A (no formula eval)",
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

// ── 2. Existing peculiar-sheets Core + HyperFormula (3.5.0) ─────────────────

function benchCorePlusHyperFormula(): BenchResult {
	const cols = makeColumns();
	const initial = makeInitialMatrix();

	let store!: ReturnType<typeof createSheetStore>;
	const hfRaw = HyperFormula.buildEmpty({ licenseKey: "gpl-v3", maxRows: 100_000 });
	const engine = adaptHyperFormula(hfRaw);
	const sData = engine.createSheet("Data");
	const sSum = engine.createSheet("Summary");

	const bulkLoadMs = timeMs(() => {
		store = createSheetStore(initial, cols);
		engine.replaceSheet(sData.id, initial);
	});

	const ids = store.rowIds();
	const overrides = new Map<number, number>();
	for (let i = 0; i < 200; i++) {
		const r = i * 250;
		store.setRowHeight(ids[r]!, 44);
		overrides.set(r, 44);
	}

	const lookupSamples = 1_000;
	let lookupSum = 0;
	const lookupMs = timeMs(() => {
		for (let i = 0; i < lookupSamples; i++) {
			const target = ids[(i * 49) % ROWS]!;
			lookupSum += Number(store.getPhysicalRowForRowId(target) ?? 0);
		}
	});
	if (lookupSum < 0) throw new Error("unreachable");

	// Install 1,000 row formulas + 5 cross-sheet 50k range formulas (in both SheetStore & HF)
	const formulaSetupMs = timeMs(() => {
		const muts = [];
		for (let r = 0; r < FORMULA_ROWS; r++) {
			muts.push({ row: physicalRow(r), col: 4, value: `=A${r + 1}+B${r + 1}*2` });
		}
		store.setCells(muts);
		engine.transaction(() => {
			for (let r = 0; r < FORMULA_ROWS; r++) {
				engine.setCell({ sheet: sData.id, row: r, col: 4 }, `=A${r + 1}+B${r + 1}*2`);
			}
			engine.replaceSheet(sSum.id, [
				["=SUM(Data!A1:A50000)"],
				["=AVERAGE(Data!A1:A50000)"],
				["=MIN(Data!A1:A50000)"],
				["=MAX(Data!A1:A50000)"],
				["=SUM(Data!E1:E1000)"],
			]);
		});
	});

	const sumVal = engine.getCellValue({ sheet: sSum.id, row: 0, col: 0 });
	if (sumVal !== 1250025000) throw new Error(`HF unexpected SUM: ${sumVal}`);

	// 4a. Incremental edit (col B -> 1 row formula + 1k SUM)
	const incLocalMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			store.setCell(physicalRow(10), 1, iter + 50);
			engine.setCell({ sheet: sData.id, row: 10, col: 1 }, iter + 50);
		}
	});

	// 4b. Incremental edit (col A -> 4x 50k cross-sheet ranges)
	const inc50kMs = timeMs(() => {
		for (let iter = 0; iter < 20; iter++) {
			store.setCell(physicalRow(10), 0, iter + 100);
			engine.setCell({ sheet: sData.id, row: 10, col: 0 }, iter + 100);
		}
	});

	// 5. Viewport slice read (50 x 5 reading evaluated display values + metrics)
	const metrics = buildRowMetrics(store.rowCount(), 28, overrides);
	let vpCells = 0;
	const vpMs = timeMs(() => {
		for (let iter = 0; iter < 1000; iter++) {
			const start = (iter * 37) % 49900;
			for (let r = start; r < start + 50; r++) {
				const top = metrics.getRowTop(visualRow(r));
				const h = metrics.getRowHeight(visualRow(r));
				if (top + h < 0) throw new Error("unreachable");
				for (let c = 0; c < 5; c++) {
					const raw = store.getCellValue(physicalRow(r), columnIdx(c));
					const val = typeof raw === "string" && raw.startsWith("=")
						? engine.getCellValue({ sheet: sData.id, row: r, col: c })
						: raw;
					if (val !== undefined) vpCells++;
				}
			}
		}
	});
	if (vpCells === 0) throw new Error("unreachable");

	const sel = emptySelection();

	// 6. Structural insertRows(500, 1) + Undo (note: peculiar-sheets syncs both store + HF!)
	const insertRowMs = timeMs(() => {
		store.insertRows(physicalRow(500), 1);
		engine.insertRows(sData.id, 500, 1);
		store.pushRowOperation({ type: "insertRows", atIndex: 500, count: 1 }, sel, sel);
	});
	const undoInsertMs = timeMs(() => {
		store.undo();
		engine.deleteRows(sData.id, 500, 1);
	});

	// 7. Structural deleteRows(500, 1) + Undo (restoring deleted row in both store + HF)
	let removedData: CellValue[][] = [];
	const deleteRowMs = timeMs(() => {
		removedData = store.deleteRows(physicalRow(500), 1);
		engine.deleteRows(sData.id, 500, 1);
		store.pushRowOperation({ type: "deleteRows", atIndex: 500, count: 1, removedData }, sel, sel);
	});
	const undoDeleteMs = timeMs(() => {
		store.undo();
		engine.transaction(() => {
			engine.insertRows(sData.id, 500, 1);
			const row = removedData[0] ?? [];
			for (let c = 0; c < row.length; c++) {
				engine.setCell({ sheet: sData.id, row: 500, col: c }, row[c] ?? null);
			}
		});
	});

	// 8. Reorder 50,000 rows (reverse) + Undo
	const oldOrder = [...store.rowIds()];
	const revOrder = [...oldOrder].reverse();
	const indexOrder = Array.from({ length: ROWS }, (_, i) => ROWS - 1 - i);
	const reorder50kMs = timeMs(() => {
		store.reorderRows(revOrder);
		engine.reorderRows(sData.id, indexOrder);
		store.pushRowReorder({ columnId: "c0", direction: "desc", oldOrder, newOrder: revOrder }, sel, sel);
	});
	const undoReorder50kMs = timeMs(() => {
		store.undo();
		engine.reorderRows(sData.id, indexOrder);
	});

	// 9. Edit + Undo + Redo (100x)
	const editUrMs = timeMs(() => {
		for (let iter = 0; iter < 100; iter++) {
			const oldVal = store.getCellValue(physicalRow(10), columnIdx(1)) ?? null;
			store.setCell(physicalRow(10), 1, iter);
			engine.setCell({ sheet: sData.id, row: 10, col: 1 }, iter);
			store.pushMutations(
				[{
					address: { row: physicalRow(10), col: columnIdx(1) },
					columnId: "c1",
					oldValue: oldVal,
					newValue: iter,
					source: "user",
				}],
				sel,
				sel,
			);
			const u = store.undo();
			if (u) {
				for (const m of u.mutations) engine.setCell({ sheet: sData.id, row: Number(m.address.row), col: Number(m.address.col) }, m.newValue);
			}
			const rd = store.redo();
			if (rd) {
				for (const m of rd.mutations) engine.setCell({ sheet: sData.id, row: Number(m.address.row), col: Number(m.address.col) }, m.newValue);
			}
		}
	});

	hfRaw.destroy();

	return {
		name: "peculiar-sheets + HyperFormula 3.5",
		bulkLoadMs,
		rowIdLookupUs: (lookupMs * 1000) / lookupSamples,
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

// ── 3. Existing peculiar-sheets Core + IronCalc WASM (0.9.1) ────────────────

async function benchCorePlusIronCalc(): Promise<BenchResult> {
	const wasm = await readFile(
		resolve(import.meta.dir, "../../packages/peculiar-sheets-ironcalc/node_modules/@ironcalc/wasm/wasm_bg.wasm"),
	);
	const engine = await createIronCalcFormulaEngine({ wasm });

	const cols = makeColumns();
	const initial = makeInitialMatrix();

	const sDataId = engine.findSheetId("Sheet1")!;
	engine.model.renameSheet(sDataId, "Data");
	const sSum = engine.createSheet("Summary");

	let store!: ReturnType<typeof createSheetStore>;
	const bulkLoadMs = timeMs(() => {
		store = createSheetStore(initial, cols);
		engine.replaceSheet(sDataId, initial);
	});

	const ids = store.rowIds();
	const overrides = new Map<number, number>();
	for (let i = 0; i < 200; i++) {
		const r = i * 250;
		store.setRowHeight(ids[r]!, 44);
		overrides.set(r, 44);
	}

	const lookupSamples = 1_000;
	let lookupSum = 0;
	const lookupMs = timeMs(() => {
		for (let i = 0; i < lookupSamples; i++) {
			const target = ids[(i * 49) % ROWS]!;
			lookupSum += Number(store.getPhysicalRowForRowId(target) ?? 0);
		}
	});
	if (lookupSum < 0) throw new Error("unreachable");

	const formulaSetupMs = timeMs(() => {
		const muts = [];
		for (let r = 0; r < FORMULA_ROWS; r++) {
			muts.push({ row: physicalRow(r), col: 4, value: `=A${r + 1}+B${r + 1}*2` });
		}
		store.setCells(muts);
		engine.transaction(() => {
			for (let r = 0; r < FORMULA_ROWS; r++) {
				engine.setCell({ sheet: sDataId, row: r, col: 4 }, `=A${r + 1}+B${r + 1}*2`);
			}
			engine.replaceSheet(sSum.id, [
				["=SUM(Data!A1:A50000)"],
				["=AVERAGE(Data!A1:A50000)"],
				["=MIN(Data!A1:A50000)"],
				["=MAX(Data!A1:A50000)"],
				["=SUM(Data!E1:E1000)"],
			]);
		});
	});

	const sumVal = engine.getCellValue({ sheet: sSum.id, row: 0, col: 0 });
	if (sumVal !== 1250025000) throw new Error(`IronCalc unexpected SUM: ${sumVal}`);

	// 4a. Incremental edit (col B -> 1 row formula + 1k SUM)
	// Note: IronCalc evaluates the full workbook on model.evaluate(); test 20 iterations so it finishes fast
	const incLocalIters = 20;
	const incLocalMs = timeMs(() => {
		for (let iter = 0; iter < incLocalIters; iter++) {
			store.setCell(physicalRow(10), 1, iter + 50);
			engine.setCell({ sheet: sDataId, row: 10, col: 1 }, iter + 50);
		}
	});

	// 4b. Incremental edit (col A -> 4x 50k ranges)
	const inc50kIters = 10;
	const inc50kMs = timeMs(() => {
		for (let iter = 0; iter < inc50kIters; iter++) {
			store.setCell(physicalRow(10), 0, iter + 100);
			engine.setCell({ sheet: sDataId, row: 10, col: 0 }, iter + 100);
		}
	});

	// 5. Viewport slice read (50 x 5 reading evaluated display values + metrics)
	const metrics = buildRowMetrics(store.rowCount(), 28, overrides);
	let vpCells = 0;
	const vpMs = timeMs(() => {
		for (let iter = 0; iter < 1000; iter++) {
			const start = (iter * 37) % 49900;
			for (let r = start; r < start + 50; r++) {
				const top = metrics.getRowTop(visualRow(r));
				const h = metrics.getRowHeight(visualRow(r));
				if (top + h < 0) throw new Error("unreachable");
				for (let c = 0; c < 5; c++) {
					const raw = store.getCellValue(physicalRow(r), columnIdx(c));
					const val = typeof raw === "string" && raw.startsWith("=")
						? engine.getCellValue({ sheet: sDataId, row: r, col: c })
						: raw;
					if (val !== undefined) vpCells++;
				}
			}
		}
	});
	if (vpCells === 0) throw new Error("unreachable");

	const sel = emptySelection();

	// 6. Structural insertRows(500, 1) + Undo
	const insertRowMs = timeMs(() => {
		store.insertRows(physicalRow(500), 1);
		engine.insertRows(sDataId, 500, 1);
		store.pushRowOperation({ type: "insertRows", atIndex: 500, count: 1 }, sel, sel);
	});
	const undoInsertMs = timeMs(() => {
		store.undo();
		engine.deleteRows(sDataId, 500, 1);
	});

	// 7. Structural deleteRows(500, 1) + Undo
	let removedData: CellValue[][] = [];
	const deleteRowMs = timeMs(() => {
		removedData = store.deleteRows(physicalRow(500), 1);
		engine.deleteRows(sDataId, 500, 1);
		store.pushRowOperation({ type: "deleteRows", atIndex: 500, count: 1, removedData }, sel, sel);
	});
	const undoDeleteMs = timeMs(() => {
		store.undo();
		engine.transaction(() => {
			engine.insertRows(sDataId, 500, 1);
			const row = removedData[0] ?? [];
			for (let c = 0; c < row.length; c++) {
				engine.setCell({ sheet: sDataId, row: 500, col: c }, row[c] ?? null);
			}
		});
	});

	// 8. Reorder 50k: IronCalc adapter implements reorderRows via O(N^2) model.moveRows calls (~1.25B steps)
	// Skip 50k reorder to avoid multi-minute stall and report explicitly.

	// 9. Edit + Undo + Redo (10x)
	const urIters = 10;
	const editUrMs = timeMs(() => {
		for (let iter = 0; iter < urIters; iter++) {
			const oldVal = store.getCellValue(physicalRow(10), columnIdx(1)) ?? null;
			store.setCell(physicalRow(10), 1, iter);
			engine.setCell({ sheet: sDataId, row: 10, col: 1 }, iter);
			store.pushMutations(
				[{
					address: { row: physicalRow(10), col: columnIdx(1) },
					columnId: "c1",
					oldValue: oldVal,
					newValue: iter,
					source: "user",
				}],
				sel,
				sel,
			);
			const u = store.undo();
			if (u) {
				for (const m of u.mutations) engine.setCell({ sheet: sDataId, row: Number(m.address.row), col: Number(m.address.col) }, m.newValue);
			}
			const rd = store.redo();
			if (rd) {
				for (const m of rd.mutations) engine.setCell({ sheet: sDataId, row: Number(m.address.row), col: Number(m.address.col) }, m.newValue);
			}
		}
	});

	engine.dispose?.();

	return {
		name: "peculiar-sheets + IronCalc WASM 0.9",
		bulkLoadMs,
		rowIdLookupUs: (lookupMs * 1000) / lookupSamples,
		formulaSetupMs,
		incEditLocalUs: (incLocalMs * 1000) / incLocalIters,
		incEdit50kUs: (inc50kMs * 1000) / inc50kIters,
		viewportReadUs: (vpMs * 1000) / 1000,
		insertRowMs,
		undoInsertMs,
		deleteRowMs,
		undoDeleteMs,
		reorder50kMs: "N/A (O(N^2) moveRows)",
		undoReorder50kMs: "N/A (O(N^2) moveRows)",
		editUndoRedoUs: (editUrMs * 1000) / urIters,
	};
}

// ── 4. Blood Unified Engine via bun:ffi (ps_engine.dll) ─────────────────────

function benchBloodViaBunFfi(): BenchResult {
	const dllPath = resolve(import.meta.dir, "out/ps_engine.dll");
	const lib = dlopen(dllPath, {
		blood_thread_enter: { args: [], returns: FFIType.i32 },
		blood_thread_leave: { args: [], returns: FFIType.void },
		ps_workbook_new: { args: [], returns: FFIType.u64 },
		ps_workbook_free: { args: [FFIType.u64], returns: FFIType.u32 },
		ps_create_sheet: { args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
		ps_bulk_load_i64_flat: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
		ps_get_row_id: { args: [FFIType.u64, FFIType.u32, FFIType.u32], returns: FFIType.u64 },
		ps_get_physical_row: { args: [FFIType.u64, FFIType.u32, FFIType.u64], returns: FFIType.i32 },
		ps_set_row_height: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.f64], returns: FFIType.i32 },
		ps_set_cell_i64: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.i64], returns: FFIType.i32 },
		ps_set_cell_str: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
		ps_get_cell_display: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
		ps_insert_rows: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
		ps_delete_rows: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
		ps_reorder_rows: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
		ps_undo: { args: [FFIType.u64], returns: FFIType.i32 },
		ps_redo: { args: [FFIType.u64], returns: FFIType.i32 },
		ps_read_viewport_json: {
			args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64],
			returns: FFIType.i32,
		},
	});

	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const outBuf = new Uint8Array(64 * 1024);
	const flatData = new BigInt64Array(ROWS * 4);
	for (let r = 0; r < ROWS; r++) {
		const base = r * 4;
		flatData[base] = BigInt(r + 1);
		flatData[base + 1] = BigInt((r % 100) + 1);
		flatData[base + 2] = BigInt((r * 3) % 997);
		flatData[base + 3] = 10n;
	}

	lib.symbols.blood_thread_enter();
	try {
		const wb = lib.symbols.ps_workbook_new();
		const dataName = enc.encode("Data");
		const sumName = enc.encode("Summary");
		const sData = lib.symbols.ps_create_sheet(wb, ptr(dataName), BigInt(dataName.length), ROWS, COLS);
		const sSum = lib.symbols.ps_create_sheet(wb, ptr(sumName), BigInt(sumName.length), 10, 4);

		const bulkLoadMs = timeMs(() => {
			lib.symbols.ps_bulk_load_i64_flat(wb, sData, ROWS, 4, ptr(flatData), BigInt(flatData.length));
		});

		const rowIds = new BigUint64Array(ROWS);
		for (let r = 0; r < ROWS; r++) {
			rowIds[r] = lib.symbols.ps_get_row_id(wb, sData, r);
		}
		for (let i = 0; i < 200; i++) {
			lib.symbols.ps_set_row_height(wb, sData, rowIds[i * 250]!, 44.0);
		}

		// 50,000 RowId lookups across bun:ffi
		let lookupSum = 0;
		const lookupMs = timeMs(() => {
			for (let r = 0; r < ROWS; r++) {
				lookupSum += lib.symbols.ps_get_physical_row(wb, sData, rowIds[r]!);
			}
		});
		if (lookupSum !== (ROWS * (ROWS - 1)) / 2) throw new Error("lookup mismatch");

		const setStr = (sheet: number, row: number, col: number, s: string) => {
			const b = enc.encode(s);
			lib.symbols.ps_set_cell_str(wb, sheet, row, col, ptr(b), BigInt(b.length));
		};

		// 1,000 row formulas + 5 cross-sheet 50k ranges (note: one FFI call per formula here)
		const formulaSetupMs = timeMs(() => {
			for (let r = 0; r < FORMULA_ROWS; r++) {
				setStr(sData, r, 4, `=A${r + 1}+B${r + 1}*2`);
			}
			setStr(sSum, 0, 0, "=SUM(Data!A1:A50000)");
			setStr(sSum, 1, 0, "=AVERAGE(Data!A1:A50000)");
			setStr(sSum, 2, 0, "=MIN(Data!A1:A50000)");
			setStr(sSum, 3, 0, "=MAX(Data!A1:A50000)");
			setStr(sSum, 4, 0, "=SUM(Data!E1:E1000)");
		});

		const nSum = lib.symbols.ps_get_cell_display(wb, sSum, 0, 0, ptr(outBuf), BigInt(outBuf.length));
		const sumStr = dec.decode(outBuf.subarray(0, nSum));
		if (sumStr !== "1250025000") throw new Error(`Blood FFI unexpected SUM: ${sumStr}`);

		// 4a. Incremental edit (1 row + 1k SUM) x100
		const incLocalMs = timeMs(() => {
			for (let iter = 0; iter < 100; iter++) {
				lib.symbols.ps_set_cell_i64(wb, sData, 10, 1, BigInt(iter + 50));
			}
		});

		// 4b. Incremental edit (4x 50k ranges) x20
		const inc50kMs = timeMs(() => {
			for (let iter = 0; iter < 20; iter++) {
				lib.symbols.ps_set_cell_i64(wb, sData, 10, 0, BigInt(iter + 100));
			}
		});

		// 5. Viewport slice read (50 x 5 JSON + JSON.parse in Bun) x1000
		// Warm metrics once
		lib.symbols.ps_read_viewport_json(wb, sData, 25000, 50, 0, 5, ptr(outBuf), BigInt(outBuf.length));
		let vpRows = 0;
		const vpMs = timeMs(() => {
			for (let iter = 0; iter < 1000; iter++) {
				const start = (iter * 37) % 49900;
				const len = lib.symbols.ps_read_viewport_json(wb, sData, start, 50, 0, 5, ptr(outBuf), BigInt(outBuf.length));
				const parsed = JSON.parse(dec.decode(outBuf.subarray(0, len)));
				vpRows += parsed.rows.length;
			}
		});
		if (vpRows !== 50000) throw new Error("vpRows mismatch");

		// 6. Structural insert_rows(500, 1) + Undo
		const insertRowMs = timeMs(() => {
			lib.symbols.ps_insert_rows(wb, sData, 500, 1);
		});
		const undoInsertMs = timeMs(() => {
			lib.symbols.ps_undo(wb);
		});

		// 7. Structural delete_rows(500, 1) + Undo
		const deleteRowMs = timeMs(() => {
			lib.symbols.ps_delete_rows(wb, sData, 500, 1);
		});
		const undoDeleteMs = timeMs(() => {
			lib.symbols.ps_undo(wb);
		});

		// 8. Reorder all 50,000 rows (reverse) + Undo
		const revOrder = new BigUint64Array(ROWS);
		for (let i = 0; i < ROWS; i++) {
			revOrder[i] = rowIds[ROWS - 1 - i]!;
		}
		const reorder50kMs = timeMs(() => {
			lib.symbols.ps_reorder_rows(wb, sData, ptr(revOrder), BigInt(revOrder.length));
		});
		const undoReorder50kMs = timeMs(() => {
			lib.symbols.ps_undo(wb);
		});

		// 9. Edit + Undo + Redo (100x)
		const editUrMs = timeMs(() => {
			for (let iter = 0; iter < 100; iter++) {
				lib.symbols.ps_set_cell_i64(wb, sData, 10, 1, BigInt(iter));
				lib.symbols.ps_undo(wb);
				lib.symbols.ps_redo(wb);
			}
		});

		lib.symbols.ps_workbook_free(wb);

		return {
			name: "Blood Engine via bun:ffi (DLL)",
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
	} finally {
		lib.symbols.blood_thread_leave();
		lib.close();
	}
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
	console.log(`Runtime: Bun ${Bun.version} | Dataset: ${ROWS.toLocaleString()} rows x 4 ints + ${FORMULA_ROWS.toLocaleString()} row formulas + 5 cross-sheet ranges\n`);

	const results: BenchResult[] = [];
	console.log("Running 1/4: peculiar-sheets Core only (SheetStore + buildRowMetrics)...");
	results.push(benchCoreOnly());

	console.log("Running 2/4: peculiar-sheets Core + HyperFormula 3.5...");
	results.push(benchCorePlusHyperFormula());

	console.log("Running 3/4: peculiar-sheets Core + IronCalc WASM 0.9...");
	results.push(await benchCorePlusIronCalc());

	console.log("Running 4/4: Blood Unified Engine via bun:ffi (ps_engine.dll)...");
	results.push(benchBloodViaBunFfi());

	console.log("\n=== HEAD-TO-HEAD COMPARISON (50,000 ROWS, BUN 1.4.4) ===\n");
	const rows = [
		["Bulk load 50k x 4", ...results.map((r) => fmtMs(r.bulkLoadMs))],
		["RowId lookup (per op)", ...results.map((r) => typeof r.rowIdLookupUs === "number" ? `${r.rowIdLookupUs.toFixed(2)} us` : r.rowIdLookupUs)],
		["Setup 1k row + 5x50k formulas", ...results.map((r) => fmtMs(r.formulaSetupMs))],
		["Incr. edit (1 row + 1k SUM)", ...results.map((r) => typeof r.incEditLocalUs === "number" ? `${r.incEditLocalUs.toFixed(2)} us` : r.incEditLocalUs)],
		["Incr. edit (4x 50k ranges)", ...results.map((r) => typeof r.incEdit50kUs === "number" ? fmtMs(r.incEdit50kUs / 1000) : r.incEdit50kUs)],
		["Viewport read (50x5 slice)", ...results.map((r) => typeof r.viewportReadUs === "number" ? `${r.viewportReadUs.toFixed(2)} us` : r.viewportReadUs)],
		["insertRows(at=500, n=1)", ...results.map((r) => fmtMs(r.insertRowMs))],
		["Undo insertRows", ...results.map((r) => fmtMs(r.undoInsertMs))],
		["deleteRows(at=500, n=1)", ...results.map((r) => fmtMs(r.deleteRowMs))],
		["Undo deleteRows", ...results.map((r) => fmtMs(r.undoDeleteMs))],
		["Reorder all 50,000 rows", ...results.map((r) => fmtMs(r.reorder50kMs))],
		["Undo 50k-row reorder", ...results.map((r) => fmtMs(r.undoReorder50kMs))],
		["Edit+Undo+Redo (per cycle)", ...results.map((r) => typeof r.editUndoRedoUs === "number" ? fmtMs(r.editUndoRedoUs / 1000) : r.editUndoRedoUs)],
	];

	const headers = ["Operation", ...results.map((r) => r.name)];
	const widths = headers.map((h, ci) =>
		Math.max(h.length, ...rows.map((row) => (row[ci] ?? "").length)),
	);
	const sep = widths.map((w) => "-".repeat(w)).join(" | ");
	console.log(headers.map((h, i) => h.padEnd(widths[i]!)).join(" | "));
	console.log(sep);
	for (const row of rows) {
		console.log(row.map((cell, i) => (cell ?? "").padEnd(widths[i]!)).join(" | "));
	}
	console.log("\nRAW_JSON=" + JSON.stringify(results));
}

await main();
