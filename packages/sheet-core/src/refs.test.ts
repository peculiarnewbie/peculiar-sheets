import { beforeAll, describe, expect, it } from "bun:test";
import { fillLine } from "./fill";
import { MAX_COLS, MAX_ROWS } from "./ops";
import {
	cellName,
	columnName,
	columnNumber,
	formulaReferences,
	fromRelative,
	offsetFormula,
	shiftFormula,
	toRelative,
} from "./refs";
import { initTestEngine } from "./testing";
import { formatDelimited, parseDelimited } from "./tsv";

beforeAll(initTestEngine);

const insert = (text: string, at = 1, count = 1) =>
	shiftFormula(text, "Main", { kind: "insert", axis: "row", at, count, sheetName: "Main" }).text;
const remove = (text: string, at: number, count = 1) =>
	shiftFormula(text, "Main", { kind: "remove", axis: "row", at, count, sheetName: "Main" }).text;

describe("reference rewriting", () => {
	it("leaves function names, text and other sheets alone", () => {
		expect(insert("=LOG10(A1)")).toBe("=LOG10(A2)");
		expect(insert('="see A5"&B1')).toBe('="see A5"&B2');
		expect(insert("=SUM(Other!A1:B10)")).toBe("=SUM(Other!A1:B10)");
		expect(insert("='Q1'!C3")).toBe("='Q1'!C3");
		expect(insert('="🎉 A1"&A1')).toBe('="🎉 A1"&A2');
	});
	it("follows explicit references to the changed sheet, whatever their case", () => {
		expect(insert("=main!A1+A1")).toBe("=main!A2+A2");
	});
	it("moves whole-row references and keeps whole columns", () => {
		expect(insert("=SUM(5:5)+SUM(A:A)")).toBe("=SUM(6:6)+SUM(A:A)");
	});
	it("shrinks a range that loses an end, and only fails when nothing is left", () => {
		expect(remove("=SUM(A1:A10)", 10)).toBe("=SUM(A1:A9)");
		expect(remove("=SUM(A1:A10)", 1)).toBe("=SUM(A1:A9)");
		expect(remove("=SUM(A3:A4)+A9", 3, 2)).toBe("=SUM(#REF!)+A7");
	});
	it("grows a range when rows are inserted inside it", () => {
		expect(insert("=SUM(A1:$A$10)", 5, 2)).toBe("=SUM(A1:$A$12)");
	});
	it("offsets relative references only", () => {
		expect(offsetFormula("=A1*$B$1+C$2", 1, 1)).toBe("=B2*$B$1+D$2");
		expect(offsetFormula("=LOG10(A1)", 1, 0)).toBe("=LOG10(A2)");
		expect(offsetFormula("=A1", -1, 0)).toBe("=#REF!");
	});
	it("names columns", () => {
		for (const col of [1, 26, 27, 702, 703, 16384]) expect(columnNumber(columnName(col))).toBe(col);
		expect(cellName({ row: 3, col: 28 })).toBe("AB3");
	});
});

describe("finding references", () => {
	const found = (text: string) =>
		formulaReferences(text).map(({ start, end, sheet, area }) => [
			text.slice(start, end),
			...(sheet === undefined ? [] : [sheet]),
			[area.row, area.col, area.rows, area.cols],
		]);

	it("tells where each one is written and which cells it means", () => {
		expect(found("=C7+B10")).toEqual([
			["C7", [7, 3, 1, 1]],
			["B10", [10, 2, 1, 1]],
		]);
		expect(found("=SUM( $b$4:A2 )*'My sheet'!c3")).toEqual([
			["$b$4:A2", [2, 1, 3, 2]],
			["'My sheet'!c3", "My sheet", [3, 3, 1, 1]],
		]);
		expect(found("=SUM(B:C,3:5)")).toEqual([
			["B:C", [1, 2, MAX_ROWS, 2]],
			["3:5", [3, 1, 3, MAX_COLS]],
		]);
	});
	it("works while the formula is still being typed", () => {
		expect(found("=SUM(A1:A3")).toEqual([["A1:A3", [1, 1, 3, 1]]]);
		expect(found("=SUM(A1:")).toEqual([["A1", [1, 1, 1, 1]]]);
		expect(found('=A1&"and B2')).toEqual([["A1", [1, 1, 1, 1]]]);
	});
	it("ignores text, functions and things that only look like cells", () => {
		expect(found("C7+B10")).toEqual([]);
		expect(found('="A1"&LOG10(2)+XFE1')).toEqual([]);
		expect(found('="🎉"&A1')).toEqual([["A1", [1, 1, 1, 1]]]);
	});
});

describe("clipboard text", () => {
	it("does not add a row for a trailing line break", () => {
		expect(parseDelimited("1\t2\r\n", "\t")).toEqual([["1", "2"]]);
	});
	it("round-trips tabs, quotes and line breaks", () => {
		const rows = [
			['say "hi"', "two\nlines"],
			["a\tb", ""],
		];
		expect(parseDelimited(formatDelimited(rows, "\t"), "\t")).toEqual(rows);
	});
	it("keeps quotes that do not wrap a cell", () => {
		expect(parseDelimited('5" pipe,ok', ",")).toEqual([['5" pipe', "ok"]]);
	});
});

describe("fill", () => {
	it("continues series in both directions, repeats text and moves formulas", () => {
		expect(fillLine(["1", "3"], 3, 1, "row")).toEqual(["5", "7", "9"]);
		expect(fillLine(["1", "3"], 2, -1, "row")).toEqual(["-1", "-3"]);
		expect(fillLine(["0.1", "0.2"], 2, 1, "row")).toEqual(["0.3", "0.4"]);
		expect(fillLine(["a", "b"], 3, 1, "row")).toEqual(["a", "b", "a"]);
		expect(fillLine(["7"], 2, 1, "col")).toEqual(["7", "7"]);
		expect(fillLine(["=A1"], 2, 1, "row")).toEqual(["=A2", "=A3"]);
		expect(fillLine(["=A1"], 2, 1, "col")).toEqual(["=B1", "=C1"]);
	});
});

describe("formulas on the clipboard", () => {
	const block = { row: 2, col: 2, rows: 3, cols: 3 };
	const at = { row: 3, col: 4 };

	it("are written relative to their cell, and read back", () => {
		const pairs = [
			["=B3*2", "=R[0]C[-2]*2"],
			["=SUM(B2:D4)", "=SUM(R[-1]C[-2]:R[1]C[0])"],
			['="A1 is "&C3&"R[0]C[0]"', '="A1 is "&R[0]C[-1]&"R[0]C[0]"'],
			["=LOG10(B4)+1", "=LOG10(R[1]C[-2])+1"],
			["=PI()", "=PI()"],
		] as const;
		for (const [formula, relative] of pairs) {
			expect(toRelative(formula, at, block)).toBe(relative);
			expect(fromRelative(relative, at, block)).toBe(formula);
		}
	});

	it("stay behind if they need cells that don't come along", () => {
		for (const formula of ["=A3", "=B5", "=SUM(B2:B9)", "=$B$3", "=B:B", "=Other!B3", "=#REF!"]) {
			expect([formula, toRelative(formula, at, block)]).toEqual([formula, undefined]);
		}
		const relatives = ["=R[0]C[-3]", "=R[9]C[0]", "=R3C2", "=C[0]:C[0]", "=R[0]:R[0]"];
		for (const text of [...relatives, "=Other!R[0]C[0]", "='My sheet'!R[0]C[0]", "=#REF!"]) {
			expect([text, fromRelative(text, at, block)]).toEqual([text, undefined]);
		}
	});
});
