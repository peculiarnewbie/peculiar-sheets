import { beforeAll, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../sheet-core/src/testing";
import init, { exportXlsx, importXlsx } from "../pkg/sheet_xlsx";

beforeAll(async () => {
	await initTestEngine();
	await init({
		module_or_path: readFileSync(
			fileURLToPath(new URL("../pkg/sheet_xlsx_bg.wasm", import.meta.url)),
		),
	});
});

it("round-trips contents, formulas, formats, merges and sizes", () => {
	const book = Workbook.create("Book");
	const sheet = book.sheets()[0]?.id ?? 1;
	const area = { row: 1, col: 1, rows: 1, cols: 2 };
	const ops: Op[] = [
		{
			t: "input",
			sheet,
			cells: [
				[1, 1, "Tea, “green”"],
				[2, 1, "4.5"],
				[2, 2, "=A2*2"],
			],
		},
		{ t: "style", sheet, area, path: "font.b", value: "true" },
		{ t: "style", sheet, area, path: "fill.color", value: "#ffcc00" },
		{ t: "merge", sheet, area },
		{ t: "size", sheet, axis: "col", from: 1, to: 1, px: 200 },
	];
	book.apply(ops);
	const file = exportXlsx(book.snapshot().bytes);
	expect(String.fromCharCode(...file.slice(0, 2))).toBe("PK");

	const copy = Workbook.adopt(importXlsx(file));
	const id = copy.sheets()[0]?.id ?? 1;
	expect(copy.displayText(id, 1, 1)).toBe("Tea, “green”");
	expect(copy.content(id, 2, 2)).toBe("=A2*2");
	expect(copy.style(id, 1, 1).font.b).toBe(true);
	expect(copy.color(copy.style(id, 1, 1).fill.color)?.toLowerCase()).toBe("#ffcc00");
	expect(copy.merges(id)).toEqual([area]);
	expect(copy.extent(id)).toEqual({ rows: 2, cols: 2 });
	expect(Math.abs(copy.size(id, "col", 1) - 200)).toBeLessThan(3);
});

it("reports a damaged file and keeps working", () => {
	expect(() => importXlsx(new Uint8Array([1, 2, 3]))).toThrow();
	expect(() => exportXlsx(new Uint8Array([1, 2, 3]))).toThrow();
	expect(exportXlsx(Workbook.create("x").snapshot().bytes).length).toBeGreaterThan(500);
});
