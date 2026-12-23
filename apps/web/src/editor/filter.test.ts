import { beforeAll, describe, expect, it } from "bun:test";
import { type CellInput, localeOf, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { copiedBlock, copyCells, pasteCells, textBlock } from "./clipboard";
import { columnTexts, dataRegion, hasHeader, visibleParts } from "./filter";
import { findCells, replaceCells } from "./find";

beforeAll(initTestEngine);

const S = 1;
function sheet(rows: string[][], row = 1, col = 1): Workbook {
	const book = Workbook.create("t");
	const cells = rows.flatMap((texts, r) =>
		texts.map((text, c): CellInput => [row + r, col + c, text]),
	);
	book.apply([{ t: "input", sheet: S, cells }]);
	return book;
}
const area = (row: number, col: number, rows: number, cols: number) => ({ row, col, rows, cols });
const NONE: ReadonlySet<number> = new Set();

describe("tables", () => {
	it("end at blank rows and columns", () => {
		const book = sheet([["a", "", "x"], ["", "b"], ["c"], [], ["apart"]], 3, 2);
		expect(dataRegion(book, S, { row: 5, col: 2 })).toEqual(area(3, 2, 3, 3));
		expect(dataRegion(book, S, { row: 7, col: 2 })).toEqual(area(7, 2, 1, 1));
	});
	it.each([
		[
			true,
			[
				["Name", "Age"],
				["Ada", "36"],
			],
		],
		[
			false,
			[
				["Ada", "36"],
				["Bob", "40"],
			],
		],
		[
			false,
			[
				["Ada", "London"],
				["Bob", "Paris"],
			],
		],
	])("have headings: %s", (expected, rows) => {
		expect(hasHeader(sheet(rows), S, area(1, 1, 2, 2))).toBe(expected);
	});
});

describe("a filter", () => {
	const book = () => {
		const result = sheet([
			["Fruit", "Kg"],
			["Fig", "1"],
			["Kiwi", "2"],
			["Fig", "3"],
			["", "4"],
		]);
		const columns = [{ col: 1, hidden: ["Fig"] }];
		result.apply([{ t: "filter", sheet: S, filter: { area: area(1, 1, 4, 2), columns } }]);
		return result;
	};
	it("hides rows by what they show, also rows added below", () => {
		expect([...book().hiddenRows(S)]).toEqual([2, 4]);
		expect(columnTexts(book(), S, 1)).toEqual([
			{ text: "Fig", count: 2 },
			{ text: "Kiwi", count: 1 },
			{ text: "", count: 1 },
		]);
	});
	it("keeps hidden rows out of copying and pasting", () => {
		const table = book();
		const hidden = table.hiddenRows(S);
		expect(visibleParts(area(1, 1, 5, 2), hidden).map(({ row, rows }) => [row, rows])).toEqual([
			[1, 1],
			[3, 1],
			[5, 1],
		]);
		const copied = copyCells(table, S, area(1, 1, 5, 2), false, hidden);
		expect(copied?.text).toBe("Fruit\tKg\nKiwi\t2\n\t4");
		const pasted = pasteCells(
			textBlock("9\n8\n7", localeOf("en")),
			table,
			S,
			area(2, 2, 1, 1),
			hidden,
		);
		table.apply(pasted?.ops ?? []);
		const column = [1, 2, 3, 4, 5, 6, 7].map((row) => table.content(S, row, 2));
		expect(column).toEqual(["Kg", "1", "9", "3", "8", "7", ""]);
	});
	it("offsets formulas by where their rows really are", () => {
		const table = book();
		table.apply([{ t: "input", sheet: S, cells: [[3, 3, "=B3*2"]] }]);
		const hidden = table.hiddenRows(S);
		const copied = copyCells(table, S, area(3, 3, 1, 1), false, hidden);
		if (!copied) throw new Error("Nothing was copied");
		const pasted = pasteCells(copiedBlock(copied, false), table, S, area(4, 3, 2, 1), hidden);
		table.apply(pasted?.ops ?? []);
		expect(table.content(S, 4, 3)).toBe("");
		expect(table.content(S, 5, 3)).toBe("=B5*2");
	});
});

describe("find and replace", () => {
	const plain = { matchCase: false, wholeCell: false, formulas: false };
	const find = (book: Workbook, query: string, options = plain) =>
		findCells(book, S, query, options, NONE).map(({ row, col }) => [row, col]);
	it("looks at what cells show, and at formulas when asked", () => {
		const book = sheet([
			["Tea", "$1,200"],
			['=A1&"pot"', "teatime"],
			["a+b", "1200"],
		]);
		expect(find(book, "tea")).toEqual([
			[1, 1],
			[2, 1],
			[2, 2],
		]);
		expect(find(book, "tea", { ...plain, wholeCell: true })).toEqual([[1, 1]]);
		expect(find(book, "tea", { ...plain, matchCase: true })).toEqual([[2, 2]]);
		expect(find(book, "1,200")).toEqual([[1, 2]]);
		expect(find(book, "1200")).toEqual([
			[1, 2],
			[3, 2],
		]);
		expect(find(book, "A1")).toEqual([]);
		expect(find(book, "A1", { ...plain, formulas: true })).toEqual([[2, 1]]);
		expect(find(book, "a+b")).toEqual([[3, 1]]);
	});
	it("replaces text, never the results of formulas", () => {
		const book = sheet([["Tea tea"], ["=A1"], ["$1.50"]]);
		const replace = (query: string, by: string, options = plain) => {
			const matches = findCells(book, S, query, options, NONE);
			return replaceCells(book, matches, query, by, options).get(S);
		};
		expect(replace("tea", "$&")).toEqual([[1, 1, "$& $&"]]);
		expect(replace(".50", "")).toBeUndefined();
		expect(replace("a1", "B9", { ...plain, formulas: true })).toEqual([[2, 1, "=B9"]]);
	});
});
