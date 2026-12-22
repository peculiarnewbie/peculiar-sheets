import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { IronCalcFormulaEngine } from "./index";
import { createIronCalcFormulaEngine } from "./index";

let engine: IronCalcFormulaEngine;

beforeAll(async () => {
	const entry = new URL(import.meta.resolve("@ironcalc/wasm"));
	const wasm = await readFile(fileURLToPath(new URL("wasm_bg.wasm", entry)));
	engine = await createIronCalcFormulaEngine({ wasm });
});

afterAll(() => {
	engine.dispose?.();
});

describe("IronCalc FormulaEngine conformance", () => {
	test("evaluates typed scalar, boolean, formula, and error values", () => {
		const sheet = engine.findSheetId("Sheet1");
		expect(sheet).toBe(0);
		engine.replaceSheet(sheet!, [
			[21, "=A1*2"],
			[true, "=1/0"],
		]);

		expect(engine.getCellValue({ sheet: sheet!, row: 0, col: 0 })).toBe(21);
		expect(engine.getCellValue({ sheet: sheet!, row: 0, col: 1 })).toBe(42);
		expect(engine.getCellValue({ sheet: sheet!, row: 1, col: 0 })).toBe(true);
		expect(engine.getCellValue({ sheet: sheet!, row: 1, col: 1 })).toBe("#DIV/0!");
		expect(engine.serializeSheet(sheet!)).toEqual([
			[21, "=A1*2"],
			[true, "=1/0"],
		]);
	});

	test("coalesces batch notifications and recalculates dependencies", () => {
		const sheet = engine.findSheetId("Sheet1")!;
		let revisions = 0;
		const unsubscribe = engine.subscribe(() => {
			revisions += 1;
		});

		engine.transaction(() => {
			engine.setCell({ sheet, row: 0, col: 0 }, 10);
			engine.setCell({ sheet, row: 0, col: 1 }, "=A1+5");
		});

		expect(revisions).toBe(1);
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(15);
		unsubscribe();
	});

	test("supports cross-sheet formulas and reference formatting", () => {
		const data = engine.findSheetId("Sheet1")!;
		engine.replaceSheet(data, [[7]]);
		const summary = engine.createSheet("Sales Summary");
		engine.replaceSheet(summary.id, [["=Sheet1!A1*3"]]);

		expect(engine.getCellValue({ sheet: summary.id, row: 0, col: 0 })).toBe(21);
		expect(
			engine.formatRange(
				{
					start: { sheet: summary.id, row: 0, col: 0 },
					end: { sheet: summary.id, row: 1, col: 1 },
				},
				data,
			),
		).toBe("'Sales Summary'!A1:B2");
	});

	test("inserts, deletes, and reorders rows while preserving formulas", () => {
		const sheet = engine.findSheetId("Sheet1")!;
		engine.replaceSheet(sheet, [
			[1, "=A1*10"],
			[2, "=A2*10"],
			[3, "=A3*10"],
		]);

		engine.insertRows(sheet, 1, 1);
		expect(engine.serializeSheet(sheet)).toEqual([
			[1, "=A1*10"],
			[null, null],
			[2, "=A3*10"],
			[3, "=A4*10"],
		]);

		engine.deleteRows(sheet, 1, 1);
		engine.reorderRows(sheet, [2, 1, 0]);
		expect(engine.serializeSheet(sheet)).toEqual([
			[3, "=A1*10"],
			[2, "=A2*10"],
			[1, "=A3*10"],
		]);
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(30);
	});

	test("moves each row to the position its order names", () => {
		const sheet = engine.findSheetId("Sheet1")!;
		engine.replaceSheet(sheet, [
			["cherry", "=A1"],
			["apple", "=A2"],
			["banana", "=A3"],
			["date", "=A4"],
		]);

		// The value at an index is the new position of the row that is there now.
		engine.reorderRows(sheet, [2, 0, 1, 3]);

		expect(engine.serializeSheet(sheet)).toEqual([
			["apple", "=A1"],
			["banana", "=A2"],
			["cherry", "=A3"],
			["date", "=A4"],
		]);
	});

	test("shrinks ranges that lose their first or last row", () => {
		const sheet = engine.findSheetId("Sheet1")!;
		const other = engine.createSheet("Shrink Other").id;
		const reset = () => {
			engine.replaceSheet(sheet, [
				[1, "=SUM(A1:A3)"],
				[2, "=A3*2"],
				[3, null],
				[4, "=SUM(A3:A4)"],
				[5, "=SUM(A3:A3)"],
			]);
			engine.replaceSheet(other, [["=SUM(Sheet1!A1:A3)"], ["=SUM(A1:A3)"]]);
		};

		reset();
		engine.deleteRows(sheet, 2, 1);
		expect(engine.serializeSheet(sheet).map((row) => row[1])).toEqual([
			"=SUM(A1:A2)",
			"=#REF!*2",
			"=SUM(A3:A3)",
			"=SUM(#REF!)",
		]);
		expect(engine.getCellValue({ sheet, row: 3, col: 1 })).toBe("#REF!");
		expect(engine.getCellValue({ sheet, row: 0, col: 1 })).toBe(3);
		expect(engine.serializeSheet(other)).toEqual([["=SUM(Sheet1!A1:A2)"], ["=SUM(A1:A3)"]]);

		reset();
		engine.deleteRows(sheet, 0, 1);
		expect(engine.serializeSheet(sheet).map((row) => row[1])).toEqual([
			"=A2*2",
			null,
			"=SUM(A2:A3)",
			"=SUM(A2:A2)",
		]);
		expect(engine.serializeSheet(other)[0]).toEqual(["=SUM(Sheet1!A1:A2)"]);
	});

	test("shrinks only what loses an end, whatever surrounds it", () => {
		const sheet = engine.findSheetId("Sheet1")!;
		const formulas = [
			'="🎉 A1:A3"&SUM($A$1:a$3)&LOG10(A5)',
			"=SUM(1:3)+SUM(A:A)+A4",
			"=SUM(A1:B3,A3:A3)",
		];
		engine.replaceSheet(sheet, [
			[1, null, formulas[0]!],
			[2, null, formulas[1]!],
			[3, null, null],
			[4, null, null],
			[5, null, formulas[2]!],
		]);
		engine.deleteRows(sheet, 2, 2);
		expect(engine.serializeSheet(sheet).map((row) => row[2])).toEqual([
			'="🎉 A1:A3"&SUM($A$1:A$2)&LOG10(A3)',
			"=SUM(1:2)+SUM(A:A)+#REF!",
			"=SUM(A1:B2,#REF!)",
		]);
	});
});
