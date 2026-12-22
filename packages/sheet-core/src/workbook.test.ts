import { beforeAll, describe, expect, it } from "bun:test";
import type { Op } from "./ops";
import { parseOps } from "./ops";
import { describeWorkbook, initTestEngine } from "./testing";
import { Workbook } from "./workbook";

beforeAll(initTestEngine);

const S = 1;
const input = (...cells: [number, number, string][]): Op => ({ t: "input", sheet: S, cells });
const area = (row: number, col: number, rows = 1, cols = 1) => ({ row, col, rows, cols });

describe("workbook", () => {
	it("formats typed values and evaluates formulas", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "$1,200.50"], [2, 1, "45%"], [3, 1, "=A1*2"], [4, 1, "=1/0"])]);
		expect(book.displayText(S, 1, 1)).toBe("$1,200.50");
		expect(book.displayText(S, 2, 1)).toBe("45%");
		expect(book.cell(S, 3, 1)).toMatchObject({ text: "$2,401.00", kind: "number" });
		expect(book.cell(S, 4, 1).kind).toBe("error");
	});

	it("shrinks ranges when their last row is removed", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "1"], [2, 1, "2"], [3, 1, "3"], [5, 2, "=SUM(A1:A3)"])]);
		const undo = book.applyInvertible([{ t: "remove", sheet: S, axis: "row", at: 3, count: 1 }]);
		expect(book.content(S, 4, 2)).toBe("=SUM(A1:A2)");
		expect(book.displayText(S, 4, 2)).toBe("3");
		book.apply(undo);
		expect(book.content(S, 5, 2)).toBe("=SUM(A1:A3)");
		expect(book.displayText(S, 5, 2)).toBe("6");
	});

	it("follows a renamed sheet in formulas", () => {
		const book = Workbook.create("t");
		book.apply([{ t: "addSheet" }]);
		const second = book.sheets()[1]?.id ?? 0;
		book.apply([input([1, 1, "=Sheet2!A1"]), { t: "renameSheet", sheet: second, name: "Data 1" }]);
		expect(book.content(S, 1, 1)).toBe("='Data 1'!A1");
	});

	const changes: Record<string, Op[]> = {
		"typing over a formula": [input([1, 1, "=B1+1"], [2, 2, ""])],
		"typing a currency": [input([9, 9, "$5"])],
		"the same cell twice": [input([1, 1, "x"], [1, 1, "y"])],
		formatting: [{ t: "style", sheet: S, area: area(1, 1, 3, 3), path: "font.b", value: "true" }],
		"fill colour": [
			{ t: "style", sheet: S, area: area(1, 1, 2, 2), path: "fill.color", value: "#ff0000" },
		],
		borders: [{ t: "border", sheet: S, area: area(2, 2, 2, 2), kind: "All", color: "#000000" }],
		"inserting rows": [{ t: "insert", sheet: S, axis: "row", at: 2, count: 2 }],
		"inserting columns": [{ t: "insert", sheet: S, axis: "col", at: 2, count: 1 }],
		"removing rows": [{ t: "remove", sheet: S, axis: "row", at: 1, count: 2 }],
		"removing columns": [{ t: "remove", sheet: S, axis: "col", at: 2, count: 1 }],
		resizing: [{ t: "size", sheet: S, axis: "col", from: 1, to: 2, px: 200 }],
		freezing: [{ t: "freeze", sheet: S, axis: "row", count: 2 }],
		merging: [{ t: "merge", sheet: S, area: area(1, 1, 2, 2) }],
		"several at once": [
			input([1, 1, "changed"]),
			{ t: "insert", sheet: S, axis: "row", at: 1, count: 1 },
			input([1, 1, "new top"]),
			{ t: "remove", sheet: S, axis: "col", at: 1, count: 1 },
		],
	};
	for (const [name, ops] of Object.entries(changes)) {
		it(`undoes and redoes ${name}`, () => {
			const book = Workbook.create("t");
			book.apply([
				input([1, 1, "1"], [2, 1, "2"], [3, 1, "3"], [2, 2, "=SUM(A1:A3)"], [4, 3, "=B2*A$1"]),
				{ t: "style", sheet: S, area: area(2, 1, 1, 2), path: "font.i", value: "true" },
				{ t: "size", sheet: S, axis: "row", from: 2, to: 2, px: 60 },
			]);
			const before = describeWorkbook(book);
			const undo = book.applyInvertible(ops);
			const after = describeWorkbook(book);
			expect(after).not.toEqual(before);
			const redo = book.applyInvertible(undo);
			expect(describeWorkbook(book)).toEqual(before);
			book.apply(redo);
			expect(describeWorkbook(book)).toEqual(after);
		});
	}
});

describe("operations from the network", () => {
	it("accepts what clients send", () => {
		const ops: Op[] = [input([1, 1, "x"]), { t: "freeze", sheet: S, axis: "row", count: 1 }];
		expect(parseOps(JSON.parse(JSON.stringify(ops))).unwrap()).toEqual(ops);
	});
	it.each([
		[{ t: "input", sheet: 1, cells: [[0, 1, "x"]] }],
		[{ t: "input", sheet: 1, cells: [[1, 1, 5]] }],
		[{ t: "style", sheet: 1, area: area(1, 1), path: "__proto__", value: "x" }],
		[{ t: "style", sheet: 1, area: area(1, 1), path: "fill.color", value: "url(x)" }],
		[{ t: "style", sheet: 1, area: area(1, 1, 1048576, 16384), path: "font.b", value: "true" }],
		[{ t: "paint", sheet: 1, row: 1, col: 1, palette: [], grid: [[0]] }],
		[{ t: "remove", sheet: 1, axis: "row", at: 1048576, count: 2 }],
		[{ t: "nope", sheet: 1 }],
		[null],
	])("refuses %j", (op) => {
		expect(parseOps([op]).isErr()).toBe(true);
	});
});
