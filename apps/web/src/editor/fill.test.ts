import { beforeAll, describe, expect, it } from "bun:test";
import { type CellInput, copyLine, fillLine, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { fillEnd, spread } from "./fill";

beforeAll(initTestEngine);

const S = 1;
const NONE: ReadonlySet<number> = new Set();
const area = (row: number, col: number, rows: number, cols: number) => ({ row, col, rows, cols });
function sheet(rows: string[][]): Workbook {
	const book = Workbook.create("t", { timeZone: "UTC" });
	const cells = rows.flatMap((texts, r) =>
		texts.map((text, c): CellInput => [r + 1, c + 1, text]).filter(([, , text]) => text !== ""),
	);
	book.apply([{ t: "input", sheet: S, cells }]);
	return book;
}
const column = (book: Workbook, col: number, rows: number) =>
	Array.from({ length: rows }, (_, index) => book.displayText(S, index + 1, col));

describe("filling", () => {
	it("continues a series with its formatting, next to a formula that is repeated", () => {
		const book = sheet([["Jan 30, 2026", "=A1"]]);
		book.apply(spread(book, S, area(1, 1, 1, 2), area(1, 1, 3, 2), NONE, fillLine));
		expect(column(book, 1, 3)).toEqual(["Jan 30, 2026", "Jan 31, 2026", "Feb 1, 2026"]);
		expect(column(book, 2, 3)).toEqual(["Jan 30, 2026", "Jan 31, 2026", "Feb 1, 2026"]);
	});

	it("repeats links and extends conditional formatting", () => {
		const book = sheet([["Site"], ["2"]]);
		const formula = {
			type: "Formula",
			formula: "=A2>1",
			format: { fill: { color: "#00ff00" } },
			stop_if_true: false,
		} as const;
		book.apply([
			{ t: "link", sheet: S, cells: [[1, 1, { type: "Internal", location: "B2" }]] },
			{ t: "rule", sheet: S, rule: { id: "big", areas: [area(2, 1, 1, 1)], rule: formula } },
		]);
		book.apply(spread(book, S, area(1, 1, 1, 1), area(1, 1, 1, 3), NONE, copyLine));
		expect(book.links(S, area(1, 1, 1, 3)).map(([, col]) => col)).toEqual([1, 2, 3]);
		book.apply(spread(book, S, area(2, 1, 1, 1), area(2, 1, 4, 1), NONE, fillLine));
		expect(book.extras(S).rules.map(({ areas }) => areas)).toEqual([[area(2, 1, 4, 1)]]);
	});

	it("passes over rows a filter hides", () => {
		const book = sheet([["1"], [""], ["kept"]]);
		book.apply(spread(book, S, area(1, 1, 1, 1), area(1, 1, 4, 1), new Set([3]), copyLine));
		expect(column(book, 1, 4)).toEqual(["1", "1", "kept", "1"]);
	});

	it("leaves out cells under a merged one", () => {
		const book = sheet([["a", "b"]]);
		book.apply([{ t: "merge", sheet: S, area: area(2, 1, 1, 2) }]);
		book.apply(spread(book, S, area(1, 1, 1, 2), area(1, 1, 3, 2), NONE, copyLine));
		expect(column(book, 1, 3)).toEqual(["a", "a", "a"]);
		expect(column(book, 2, 3)).toEqual(["b", "", "b"]);
	});
});

describe("how far a double click fills", () => {
	it("goes down to the end of the table around it", () => {
		const book = sheet([["1", "=A1"], ["2"], ["3"], [""], ["9"]]);
		expect(fillEnd(book, S, area(1, 2, 1, 1), NONE)).toEqual(area(1, 2, 3, 1));
	});

	it("doesn't care about gaps in the column next to it", () => {
		const book = sheet([
			["1", "x", "=A1"],
			["2", ""],
			["3", "z"],
		]);
		expect(fillEnd(book, S, area(1, 3, 1, 1), NONE)).toEqual(area(1, 3, 3, 1));
	});

	it("stops above cells that hold something", () => {
		const book = sheet([["1", "=A1"], ["2"], ["3", "mine"], ["4"]]);
		expect(fillEnd(book, S, area(1, 2, 1, 1), NONE)).toEqual(area(1, 2, 2, 1));
		expect(fillEnd(book, S, area(2, 2, 1, 1), NONE)).toBeUndefined();
	});

	it("does nothing without anything to go along", () => {
		const book = sheet([["1"], ["2"]]);
		expect(fillEnd(book, S, area(1, 1, 2, 1), NONE)).toBeUndefined();
		expect(fillEnd(book, S, area(9, 9, 1, 1), NONE)).toBeUndefined();
	});
});
