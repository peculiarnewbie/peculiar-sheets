import { describe, expect, it } from "bun:test";
import { parseTSV, serializeToTSV, buildPasteMutations } from "./clipboard";
import type { CellValue, ColumnDef } from "../types";

describe("clipboard", () => {
	describe("serializeToTSV", () => {
		it("should serialize a range to TSV", () => {
			const cells: CellValue[][] = [
				["a", "b", "c"],
				[1, 2, 3],
				[true, false, null],
			];
			const result = serializeToTSV(cells, {
				start: { row: 0, col: 0 },
				end: { row: 2, col: 2 },
			});
			expect(result).toBe("a\tb\tc\n1\t2\t3\ntrue\tfalse\t");
		});

		it("should serialize a partial range", () => {
			const cells: CellValue[][] = [
				["a", "b", "c"],
				[1, 2, 3],
			];
			const result = serializeToTSV(cells, {
				start: { row: 0, col: 1 },
				end: { row: 1, col: 2 },
			});
			expect(result).toBe("b\tc\n2\t3");
		});
	});

	describe("parseTSV", () => {
		it("should parse TSV into cell values", () => {
			const result = parseTSV("hello\t42\ttrue\n\tfalse\t3.14");
			expect(result).toEqual([
				["hello", 42, true],
				[null, false, 3.14],
			]);
		});

		it("should parse CRLF line endings", () => {
			const result = parseTSV("a\tb\r\nc\td");
			expect(result).toEqual([
				["a", "b"],
				["c", "d"],
			]);
		});

		it("should handle empty string", () => {
			expect(parseTSV("")).toEqual([]);
		});

		it("should parse single cell", () => {
			const result = parseTSV("hello");
			expect(result).toEqual([["hello"]]);
		});

		it("should preserve formulas with a single leading equals", () => {
			const result = parseTSV("=E10+E6");
			expect(result).toEqual([["=E10+E6"]]);
		});

		it("should normalize pasted formulas with repeated leading equals", () => {
			const result = parseTSV("==E10+E6");
			expect(result).toEqual([["=E10+E6"]]);
		});
	});

	describe("spreadsheet clipboard text", () => {
		it("does not turn the trailing line break into an extra row", () => {
			expect(parseTSV("1\t2\r\n")).toEqual([[1, 2]]);
			expect(parseTSV("1\n2\n")).toEqual([[1], [2]]);
		});

		it("keeps an empty last row that was really copied", () => {
			expect(parseTSV("1\r\n\r\n")).toEqual([[1], [null]]);
		});

		it("keeps quoted cells with line breaks, tabs and quotes whole", () => {
			expect(parseTSV('"two\r\nlines"\tb\r\n"a\tb"\t"say ""hi"""\r\n')).toEqual([
				["two\r\nlines", "b"],
				["a\tb", 'say "hi"'],
			]);
		});

		it("reads quotes literally when they do not wrap the whole cell", () => {
			expect(parseTSV('5" pipe\t"a" or "b"\n"open\tnext')).toEqual([
				['5" pipe', '"a" or "b"'],
				['"open', "next"],
			]);
		});

		it("does not turn white space into zero", () => {
			expect(parseTSV("a\t \tb")).toEqual([["a", " ", "b"]]);
		});

		it("round-trips cells with tabs, quotes and line breaks", () => {
			const cells: CellValue[][] = [
				['say "hi"', "two\nlines"],
				["a\tb", '"quoted"'],
			];
			const range = { start: { row: 0, col: 0 }, end: { row: 1, col: 1 } };
			const text = serializeToTSV(cells, range);
			expect(text.startsWith('say "hi"\t')).toBe(true);
			expect(parseTSV(text)).toEqual(cells);
		});
	});

	describe("buildPasteMutations", () => {
		const columns: ColumnDef[] = [
			{ id: "a", header: "A" },
			{ id: "b", header: "B" },
			{ id: "c", header: "C", editable: false },
		];

		it("should build mutations for paste", () => {
			const parsed: CellValue[][] = [[10, 20]];
			const currentCells: CellValue[][] = [[1, 2, 3]];
			const mutations = buildPasteMutations(parsed, { row: 0, col: 0 }, currentCells, columns);
			expect(mutations).toHaveLength(2);
			expect(mutations[0]!.oldValue).toBe(1);
			expect(mutations[0]!.newValue).toBe(10);
			expect(mutations[1]!.oldValue).toBe(2);
			expect(mutations[1]!.newValue).toBe(20);
		});

		it("should skip non-editable columns", () => {
			const parsed: CellValue[][] = [[10, 20, 30]];
			const currentCells: CellValue[][] = [[1, 2, 3]];
			const mutations = buildPasteMutations(parsed, { row: 0, col: 0 }, currentCells, columns);
			expect(mutations).toHaveLength(2); // Column C is not editable
		});
	});
});
