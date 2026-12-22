import { beforeAll, describe, expect, it } from "bun:test";
import { type Area, type CellInput, type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import {
	type CellBlock,
	type CopiedCells,
	copiedBlock,
	copyCells,
	pasteCells,
	textBlock,
} from "./clipboard";

beforeAll(initTestEngine);

const S = 1;
const NONE: ReadonlySet<number> = new Set();
const area = (row: number, col: number, rows: number, cols: number) => ({ row, col, rows, cols });
function column(texts: string[]): Workbook {
	const book = Workbook.create("t", { timeZone: "UTC" });
	const cells = texts.map((text, index): CellInput => [index + 1, 1, text]);
	book.apply([{ t: "input", sheet: S, cells }]);
	return book;
}
function put(book: Workbook, block: CellBlock, target: Area, cut?: CopiedCells): void {
	const pasted = pasteCells(block, book, S, target, NONE, cut);
	if (!pasted) throw new Error("Nothing was pasted");
	book.apply(pasted.ops);
}
/** Copies from column A to column C, and returns what is there then. */
function paste(
	book: Workbook,
	rows: [from: number, count: number],
	valuesOnly: boolean,
	cut = false,
) {
	const copied = copyCells(book, S, area(rows[0], 1, rows[1], 1), cut, NONE);
	if (!copied) throw new Error("Nothing was copied");
	const block = copiedBlock(copied, valuesOnly);
	put(book, block, area(1, 3, 1, 1), cut ? copied : undefined);
	return Array.from({ length: rows[1] }, (_, index) => book.content(S, index + 1, 3));
}

describe("pasting values only", () => {
	it("leaves formulas and formatting behind", () => {
		const book = column(["10", "=A1/3", '="0"&"07"', "=A1>3", "=1/0", '=""', "'=A1", "milk"]);
		const bold: Op = {
			t: "style",
			sheet: S,
			area: area(1, 1, 8, 1),
			path: "font.b",
			value: "true",
		};
		const green: Op = { ...bold, area: area(1, 3, 8, 1), path: "fill.color", value: "#00ff00" };
		book.apply([bold, green]);
		const pasted = paste(book, [1, 8], true);
		expect(pasted).toEqual([
			"10",
			"3.3333333333333",
			"'007",
			"TRUE",
			"#DIV/0!",
			"",
			"'=A1",
			"milk",
		]);
		const { font, fill } = book.style(S, 2, 3);
		expect([Boolean(font.b), book.color(fill.color)?.toLowerCase()]).toEqual([false, "#00ff00"]);
		expect(paste(book, [1, 2], false)).toEqual(["10", "=C1/3"]);
	});

	it("keeps dates dates, and small numbers exact", () => {
		const book = column(["1/31/2026", "=A1+0.5", "=1/3000000", "=A1"]);
		paste(book, [1, 4], true);
		expect([1, 2, 4].map((row) => book.displayText(S, row, 3))).toEqual([
			"1/31/2026",
			"1/31/2026 12:00:00",
			"1/31/2026",
		]);
		const [[small] = []] = book.values(S, area(3, 3, 1, 1));
		expect(small && "number" in small ? small.number * 3_000_000 : 0).toBeCloseTo(1, 10);
		expect(book.style(S, 3, 3).num_fmt).toBe("general");
	});

	it("still moves cells that were cut", () => {
		const book = column(["10", "=A1*2"]);
		expect(paste(book, [2, 1], true, true)).toEqual(["20"]);
		expect(book.content(S, 2, 1)).toBe("");
	});
});

describe("cells that a formula fills", () => {
	const shown = (book: Workbook, col: number) =>
		[1, 2, 3, 4].map((row) => book.displayText(S, row, col));
	it("are filled again by a copy of the formula", () => {
		const book = column(["=SEQUENCE(4)"]);
		expect(paste(book, [1, 4], false)).toEqual(["=SEQUENCE(4)", "", "", ""]);
		expect(shown(book, 3)).toEqual(["1", "2", "3", "4"]);
	});
	it("are copied as values without the formula", () => {
		const book = column(["=SEQUENCE(4)"]);
		expect(paste(book, [2, 2], false)).toEqual(["2", "3"]);
		expect(paste(book, [1, 4], true)).toEqual(["1", "2", "3", "4"]);
	});
	it("are part of a large selection", () => {
		const book = column(["=SEQUENCE(4)"]);
		const copied = copyCells(book, S, area(1, 1, 10_000, 1), false, NONE);
		expect(copied?.text).toBe("1\n2\n3\n4");
	});
});

describe("merged cells", () => {
	const texts = (book: Workbook, target: Area) =>
		Array.from({ length: target.rows }, (_, r) =>
			Array.from({ length: target.cols }, (_, c) =>
				book.content(S, target.row + r, target.col + c),
			),
		);
	/** A1:B1 merged over two columns of numbers. */
	function table(): Workbook {
		const book = column(["Title", "1", "3"]);
		book.apply([
			{ t: "input", sheet: S, cells: [[2, 2, "2"]] },
			{ t: "merge", sheet: S, area: area(1, 1, 1, 2) },
		]);
		return book;
	}
	const copy = (book: Workbook, from: Area, cut = false) => {
		const copied = copyCells(book, S, from, cut, NONE);
		if (!copied) throw new Error("Nothing was copied");
		return copied;
	};

	it("come along, as often as the block is repeated", () => {
		const book = table();
		put(book, copiedBlock(copy(book, area(1, 1, 2, 2)), false), area(5, 1, 4, 2));
		expect(book.merges(S)).toEqual([area(1, 1, 1, 2), area(5, 1, 1, 2), area(7, 1, 1, 2)]);
		expect(texts(book, area(5, 1, 4, 2))).toEqual([
			["Title", ""],
			["1", "2"],
			["Title", ""],
			["1", "2"],
		]);
	});

	it("can be cut", () => {
		const book = table();
		const copied = copy(book, area(1, 1, 2, 2), true);
		put(book, copiedBlock(copied, false), area(5, 1, 1, 1), copied);
		expect(
			texts(book, area(1, 1, 2, 2))
				.flat()
				.join(""),
		).toBe("");
		expect(texts(book, area(5, 1, 2, 2))).toEqual([
			["Title", ""],
			["1", "2"],
		]);
	});

	it("take a single value without coming apart", () => {
		const book = table();
		put(book, copiedBlock(copy(book, area(3, 1, 1, 1)), false), area(1, 1, 1, 2));
		expect(texts(book, area(1, 1, 1, 2))).toEqual([["3", ""]]);
		expect(book.merges(S)).toEqual([area(1, 1, 1, 2)]);
	});

	it("give way to text that needs the room, and only then", () => {
		const book = table();
		put(book, textBlock("New\t\n8\t9"), area(1, 1, 1, 1));
		expect(book.merges(S)).toEqual([area(1, 1, 1, 2)]);
		expect(texts(book, area(1, 1, 2, 2))).toEqual([
			["New", ""],
			["8", "9"],
		]);
		put(book, textBlock("a\tb\n\t"), area(1, 1, 1, 1));
		expect(book.merges(S)).toEqual([]);
		expect(texts(book, area(1, 1, 1, 2))).toEqual([["a", "b"]]);
	});

	it("are undone together with the paste", () => {
		const book = table();
		const before = copy(book, area(1, 1, 3, 2));
		const pasted = pasteCells(textBlock("a\tb\nc\td"), book, S, area(1, 1, 1, 1), NONE);
		const undo = book.applyInvertible(pasted?.ops ?? []);
		book.apply(undo);
		const after = copy(book, area(1, 1, 3, 2));
		expect([after.contents, after.merges]).toEqual([before.contents, before.merges]);
	});
});
