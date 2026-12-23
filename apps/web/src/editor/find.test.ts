import { beforeAll, expect, it } from "bun:test";
import { type CellInput, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { type FindOptions, findCells, replaceCells } from "./find";

beforeAll(initTestEngine);

const NONE: ReadonlySet<number> = new Set();
const options: FindOptions = { matchCase: false, wholeCell: false, formulas: false };
function sheet(locale: string, cells: CellInput[]): Workbook {
	const book = Workbook.create("t");
	book.apply([
		{ t: "settings", settings: { locale } },
		{ t: "input", sheet: 1, cells },
	]);
	return book;
}
const rows = (book: Workbook, query: string, more: Partial<FindOptions> = {}) =>
	findCells(book, 1, query, { ...options, ...more }, NONE).map(({ row }) => row);

it("finds and replaces numbers and dates as the document writes them", () => {
	const book = sheet("de", [
		[1, 1, "1.5"],
		[2, 1, "46053", "dd.mm.yyyy"],
		[3, 1, "=SUM(A1,1.5)"],
		[4, 1, "about 1,5"],
	]);
	expect(rows(book, "1,5")).toEqual([1, 4]);
	expect(rows(book, "1,5", { formulas: true })).toEqual([1, 3, 4]);
	expect(rows(book, ".2026")).toEqual([2]);
	const all = { ...options, formulas: true };
	for (const [query, next] of [
		["1,5", "2,5"],
		[".2026", ".2027"],
	] as const) {
		const matches = findCells(book, 1, query, all, NONE);
		for (const [id, cells] of replaceCells(book, matches, query, next, all)) {
			book.apply([{ t: "input", sheet: id, cells }]);
		}
	}
	expect([1, 2, 3, 4].map((row) => book.displayText(1, row, 1))).toEqual([
		"2,5",
		"31.01.2027",
		"5",
		"about 2,5",
	]);
});

it("passes over rows and columns that are out of sight", () => {
	const cells = [1, 2, 3].flatMap((row) => [1, 2].map((col): CellInput => [row, col, "tea"]));
	const book = sheet("en", cells);
	const hide = { t: "hide", sheet: 1, hidden: true } as const;
	book.apply([
		{ ...hide, axis: "row", from: 2, to: 2 },
		{ ...hide, axis: "col", from: 1, to: 1 },
	]);
	const found = findCells(book, 1, "tea", options, NONE);
	expect(found.map(({ row, col }) => [row, col])).toEqual([
		[1, 2],
		[3, 2],
	]);
});
