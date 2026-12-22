import { beforeAll, describe, expect, it } from "bun:test";
import { keepThreads } from "./extras";
import { type Chart, type Op, parseOps } from "./ops";
import { decodeSnapshot, encodeSnapshot } from "./snapshot";
import { sortedOrder } from "./sort";
import { describeWorkbook, initTestEngine } from "./testing";
import { type CellValue, Workbook } from "./workbook";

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

	it("reads exact values without leaving a trace", () => {
		const book = Workbook.create("t");
		const typed = ["=1/3", "12/22/2026", "=A2+0.5", "50%", "$1,234.567", "'0012", "=TRUE", "=1/0"];
		typed.push("=2/3*1e-300", '="x"&1', "", "-7");
		book.apply([input(...typed.map((text, i): [number, number, string] => [i + 1, 1, text]))]);
		const before = describeWorkbook(book);
		const values = book.values(S, area(1, 1, typed.length)).map(([value]) => value);
		const number = (index: number) => {
			const value = values[index];
			return value && "number" in value ? value.number : Number.NaN;
		};
		expect(number(0)).toBeCloseTo(1 / 3, 13);
		expect(number(8) / (2e-300 / 3)).toBeCloseTo(1, 13);
		expect(values[1]).toEqual({ kind: "date", number: 46378 });
		expect(values[2]).toEqual({ kind: "date", number: 46378.5 });
		expect(values.slice(3, 8)).toEqual([
			{ kind: "number", number: 0.5 },
			{ kind: "number", number: 1234.567 },
			{ kind: "text", text: "0012" },
			{ kind: "boolean", text: "TRUE" },
			{ kind: "error", text: "#DIV/0!" },
		]);
		expect(values.slice(9)).toEqual([
			{ kind: "text", text: "x1" },
			{ kind: "empty" },
			{ kind: "number", number: -7 },
		]);
		expect(describeWorkbook(book)).toEqual(before);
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

	const chart: Chart = {
		id: "chart",
		kind: "column",
		title: "Sales",
		stacked: false,
		area: area(1, 1, 4, 2),
		header: false,
		labels: true,
		cell: { row: 2, col: 4 },
		...{ dx: 5, dy: 5, width: 400, height: 300 },
	};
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
		sorting: [{ t: "sort", sheet: S, area: area(1, 1, 4, 3), order: [2, 0, 3, 1] }],
		filtering: [
			{
				t: "filter",
				sheet: S,
				filter: { area: area(1, 1, 4), columns: [{ col: 1, hidden: ["2"] }] },
			},
		],
		"adding a chart": [{ t: "chart", sheet: S, chart: { ...chart, id: "new" } }],
		"removing a chart": [{ t: "removeChart", sheet: S, id: "chart" }],
		"moving a comment": [{ t: "moveComment", sheet: S, thread: "t", cell: { row: 9, col: 9 } }],
		"removing what a chart and a comment refer to": [
			{ t: "remove", sheet: S, axis: "row", at: 1, count: 4 },
		],
		"removing a filtered column": [{ t: "remove", sheet: S, axis: "col", at: 2, count: 1 }],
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
				{ t: "chart", sheet: S, chart },
				{
					t: "filter",
					sheet: S,
					filter: { area: area(1, 1, 4, 3), columns: [{ col: 2, hidden: ["6"] }] },
				},
				{
					t: "comment",
					sheet: S,
					thread: "t",
					cell: { row: 2, col: 2 },
					message: { id: "m", author: { name: "Ada" }, at: 0, text: "Really?" },
				},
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

describe("sorting", () => {
	it("moves whole rows with their formulas and formats", () => {
		const book = Workbook.create("t");
		book.apply([
			input([1, 1, "b"], [1, 2, "$2"], [1, 3, "=B1*2"], [2, 1, "a"], [2, 2, "7%"], [2, 3, "=B2*2"]),
			{ t: "style", sheet: S, area: area(1, 1), path: "font.b", value: "true" },
			{ t: "sort", sheet: S, area: area(1, 1, 2, 3), order: [1, 0] },
		]);
		const shown = [1, 2].map((row) => [1, 2, 3].map((col) => book.displayText(S, row, col)));
		expect(shown).toEqual([
			["a", "7%", "0.14"],
			["b", "$2", "$4"],
		]);
		expect(book.content(S, 2, 3)).toBe("=B2*2");
		expect([1, 2].map((row) => Boolean(book.style(S, row, 1).font.b))).toEqual([false, true]);
	});

	it("leaves blocks with merged cells alone", () => {
		const book = Workbook.create("t");
		book.apply([
			input([1, 1, "b"], [3, 1, "a"]),
			{ t: "merge", sheet: S, area: area(1, 1, 2, 1) },
			{ t: "sort", sheet: S, area: area(1, 1, 3, 1), order: [2, 0, 1] },
		]);
		expect(book.content(S, 1, 1)).toBe("b");
	});

	it("orders numbers, text and the rest as people expect", () => {
		const book = Workbook.create("t");
		const typed = [
			"item 10",
			"",
			"3",
			"Item 2",
			"=1/0",
			"TRUE",
			"2026-01-31",
			"-1",
			"émile",
			"Eve",
		];
		book.apply([input(...typed.map((text, i): [number, number, string] => [i + 1, 1, text]))]);
		const values = book.values(S, area(1, 1, typed.length)).flat();
		const sorted = (descending: boolean) =>
			sortedOrder([{ values, descending }]).map((index) => typed[index]);
		const up = ["-1", "3", "2026-01-31", "émile", "Eve", "Item 2", "item 10", "TRUE", "=1/0"];
		expect(sorted(false)).toEqual([...up, ""]);
		expect(sorted(true)).toEqual([...up.toReversed(), ""]);
		const text = (value: string): CellValue => ({ kind: "text", text: value });
		const cities = { values: ["b", "a", "b", "a"].map(text), descending: false };
		const names = { values: ["x", "x", "y", "y"].map(text), descending: true };
		expect(sortedOrder([cities, names])).toEqual([3, 1, 2, 0]);
	});
});

it("keeps filters, charts and comments in snapshots", () => {
	const book = Workbook.create("t");
	const message = { id: "m", author: { id: "u", name: "Ada" }, at: 5, text: "Hi" };
	book.apply([
		{ t: "filter", sheet: S, filter: { area: area(1, 1, 4), columns: [] } },
		{ t: "comment", sheet: S, thread: "t", cell: { row: 1, col: 1 }, message },
	]);
	const stored = decodeSnapshot(encodeSnapshot({ ...book.snapshot(), revision: 3 }).buffer);
	expect(stored.revision).toBe(3);
	const copy = Workbook.load(stored);
	expect(copy.extras(S)).toEqual(book.extras(S));
	copy.apply([{ t: "duplicateSheet", sheet: S }]);
	const second = copy.extras(copy.sheets()[1]?.id ?? 0);
	expect(second).toEqual({ ...book.extras(S), threads: [] });
});

it("keeps comments when an earlier version comes back", () => {
	const thread = (id: string, row?: number) => ({
		id,
		...(row ? { cell: { row, col: 1 } } : {}),
		resolved: false,
		messages: [],
	});
	const held = (...threads: ReturnType<typeof thread>[]) => ({ charts: [], threads });
	const then = { 1: held(thread("moved", 1), thread("deleted", 2)), 3: held(thread("back", 5)) };
	const now = { 1: held(thread("moved", 9), thread("new", 4)), 2: held(thread("orphan", 7)) };
	const kept = keepThreads(then, now, [1, 3]);
	expect(kept[1]?.threads).toEqual([thread("moved", 1), thread("new", 4), thread("orphan")]);
	expect(kept[3]?.threads).toEqual([thread("back", 5)]);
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
		[{ t: "sort", sheet: 1, area: area(1, 1, 2), order: [0, 0] }],
		[{ t: "sort", sheet: 1, area: area(1, 1, 2), order: [0] }],
		[{ t: "filter", sheet: 1, filter: { area: area(1, 1), columns: [{ col: 0, hidden: [] }] } }],
		[{ t: "comment", sheet: 1, thread: "t", message: { id: "m", author: {}, at: 0, text: "x" } }],
		[{ t: "removeChart", sheet: 1, id: "" }],
		[{ t: "nope", sheet: 1 }],
		[null],
	])("refuses %j", (op) => {
		expect(parseOps([op]).isErr()).toBe(true);
	});
});
