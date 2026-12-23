import { afterEach, beforeAll, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { Model } from "@peculiarnewbie/ironcalc-wasm";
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

	it("switches references between moving and fixed", () => {
		const book = Workbook.create("t");
		const press = (text: string, from: number, to = from) => {
			const steps = [{ text, from, to }];
			for (let i = 0; i < 4; i++) {
				const last = steps.at(-1) ?? { text, from, to };
				steps.push(book.cycleReference(last.text, last.from, last.to));
			}
			return steps.slice(1).map((step) => step.text);
		};
		expect(press("=A1+B2", 3)).toEqual(["=$A$1+B2", "=A$1+B2", "=$A1+B2", "=A1+B2"]);
		expect(press("=A1+B2", 0, 6)[0]).toBe("=$A$1+$B$2");
		// The caret stays with its reference, also behind a character of two halves.
		const step = book.cycleReference('="🎉"&A1', 8, 8);
		expect(step).toEqual({ text: '="🎉"&$A$1', from: 10, to: 10 });
		expect(book.cycleReference("A1 is text", 1, 1).text).toBe("A1 is text");
	});

	it("knows how cells look that nobody formatted", () => {
		const book = Workbook.create("t");
		const plain = book.plainStyle(S);
		book.apply([
			{ t: "style", sheet: S, area: area(1, 1), path: "font.b", value: "true" },
			{ t: "style", sheet: S, area: area(1, 1), path: "num_fmt", value: "0.00" },
			{ t: "paint", sheet: S, row: 1, col: 1, palette: [plain], grid: [[0]] },
		]);
		expect(book.style(S, 1, 1)).toEqual(book.style(S, 5, 5));
	});

	it("undoes typing over a text that got the format of another cell", () => {
		const book = Workbook.create("t");
		const plain = book.plainStyle(S);
		book.apply([
			input([1, 1, "'007"]),
			{ t: "paint", sheet: S, row: 1, col: 1, palette: [plain], grid: [[0]] },
		]);
		expect(book.content(S, 1, 1)).toBe("'007");
		const before = describeWorkbook(book);
		book.apply(book.applyInvertible([input([1, 1, "=B1+1"])]));
		expect(describeWorkbook(book)).toEqual(before);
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
	const held = (...threads: ReturnType<typeof thread>[]) => ({
		charts: [],
		threads,
		rules: [],
	});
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

describe("conditional formatting", () => {
	/** A1:A40 turns red above 50, and green while it is blank. */
	function withRules(...cells: [number, number, string][]): Workbook {
		const model = new Model("t", "en", "UTC", "en");
		model.addConditionalFormatting(0, "A1:A40", {
			type: "CellIs",
			operator: "GreaterThan",
			formula: "50",
			formula2: null,
			format: { fill: { color: RED } },
			stop_if_true: false,
		});
		model.addConditionalFormatting(0, "A1:A40", {
			type: "Blanks",
			format: { fill: { color: GREEN } },
			stop_if_true: false,
		});
		const book = Workbook.load(Workbook.adopt(model.toBytes()).snapshot());
		book.apply([input(...cells)]);
		return book;
	}
	const fill = (book: Workbook, row: number) => book.shownStyle(S, row, 1).fill.color;
	const RED = "#FF0000";
	const GREEN = "#00FF00";

	it("does not become permanent when formatting is undone", () => {
		const book = withRules([1, 1, "100"]);
		book.apply(
			book.applyInvertible([
				{ t: "style", sheet: S, area: area(1, 1), path: "font.b", value: "true" },
			]),
		);
		expect([fill(book, 1), book.style(S, 1, 1).font.b ?? false]).toEqual([RED, false]);
		book.apply([input([1, 1, "1"])]);
		expect(fill(book, 1)).toBeUndefined();
	});

	it("keeps out of the cell's own style, also next to merged cells", () => {
		const book = withRules([1, 1, "100"]);
		book.apply([{ t: "merge", sheet: S, area: area(1, 1, 3, 1) }]);
		const [own] = book.applyInvertible([
			{ t: "style", sheet: S, area: area(2, 1, 1, 2), path: "font.i", value: "true" },
		]);
		expect(own?.t === "paint" ? own.palette.map((style) => style.fill.color) : own).toEqual([
			undefined,
		]);
		expect([fill(book, 1), book.style(S, 1, 1).fill.color]).toEqual([RED, undefined]);
	});

	it("does not become permanent when typing is undone", () => {
		const book = withRules([1, 1, "100"], [3, 1, "200"]);
		book.apply(book.applyInvertible([input([1, 1, "$90"], [3, 1, "80%"])]));
		expect([fill(book, 1), fill(book, 3)]).toEqual([RED, RED]);
		book.apply([input([1, 1, "1"], [3, 1, "1"])]);
		expect([fill(book, 1), fill(book, 3)]).toEqual([undefined, undefined]);
	});

	it("does not become permanent past the last cell, where a blank row has a colour of its own", () => {
		const book = withRules([1, 1, "1"]);
		const blue: Op = {
			t: "style",
			sheet: S,
			area: area(30, 1, 1, 200),
			path: "fill.color",
			value: "#0000FF",
		};
		book.apply([blue]);
		expect([fill(book, 1), fill(book, 20), fill(book, 30)]).toEqual([undefined, GREEN, GREEN]);
		const painted = book.capturePaint(S, area(1, 1, 40, 2));
		expect(painted.palette.map(({ fill }) => fill.color)).toEqual([undefined, "#0000FF"]);
		expect(painted.grid.map((cells) => cells.join(""))).toEqual(
			Array.from({ length: 40 }, (_, index) => (index === 29 ? "11" : "00")),
		);
	});

	it("stays with the values when they are sorted, in every copy", () => {
		const book = withRules([1, 1, "100"], [2, 1, "1"]);
		const server = Workbook.load(book.snapshot(), { evaluate: false });
		const sort: Op = { t: "sort", sheet: S, area: area(1, 1, 2, 1), order: [1, 0] };
		book.apply([sort]);
		server.apply([sort]);
		expect([fill(book, 1), fill(book, 2)]).toEqual([undefined, RED]);
		const block = area(1, 1, 2, 1);
		expect(server.capturePaint(S, block)).toEqual(book.capturePaint(S, block));
		book.apply([input([1, 1, "1"], [2, 1, "1"])]);
		expect([fill(book, 1), fill(book, 2)]).toEqual([undefined, undefined]);
	});
});

describe("dates and times", () => {
	const values = (book: Workbook, block: ReturnType<typeof area>) =>
		book
			.values(S, block)
			.flatMap((row) => row.map((value) => ("number" in value ? value.number : value)));

	it("adds up typed times", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "12:30"], [2, 1, "0:45"], [3, 1, "=SUM(A1:A2)"])]);
		expect(book.displayText(S, 1, 1)).toBe("12:30");
		expect(values(book, area(3, 1))[0]).toBeCloseTo(13.25 / 24, 10);
	});

	it("shows every minute as it was typed", () => {
		const two = (part: number) => String(part).padStart(2, "0");
		const minutes = Array.from(
			{ length: 1440 },
			(_, at) => `${Math.floor(at / 60)}:${two(at % 60)}`,
		);
		const columns = [
			minutes,
			minutes.map((minute) => `1/31/2026 ${minute}`),
			minutes.map((minute, at) => `${minute}:${two((at * 7) % 60)}`),
			minutes.map(
				(_, at) => `${Math.floor(at / 60) % 12 || 12}:${two(at % 60)} ${at < 720 ? "AM" : "PM"}`,
			),
		];
		const book = Workbook.create("t", { evaluate: false });
		const typed = columns.flatMap((column, c) =>
			column.map((text, r): [number, number, string] => [r + 1, c + 1, text]),
		);
		book.apply([input(...typed)]);
		const shown = columns.map((column, c) =>
			column.map((_, r) => book.displayText(S, r + 1, c + 1)),
		);
		expect(shown).toEqual(columns);
		expect(minutes.map((_, r) => book.cell(S, r + 1, 1).text)).toEqual(minutes);
	});

	it("shows calculated times to the minute", () => {
		const book = Workbook.create("t");
		const format = (row: number, value: string): Op => ({
			t: "style",
			sheet: S,
			area: area(row, 3),
			path: "num_fmt",
			value,
		});
		book.apply([
			input(
				...["h:mm", "h:mm:ss", "h:mm AM/PM", "[h]:mm:ss"].flatMap(
					(_, r): [number, number, string][] => [
						[r + 1, 1, "6:00"],
						[r + 1, 2, "13:00"],
						[r + 1, 3, `=B${r + 1}-A${r + 1}`],
					],
				),
				[5, 1, "1/31/2026 23:59:59"],
				[5, 3, "=A5+0.9/86400"],
			),
			format(1, "h:mm"),
			format(2, "h:mm:ss"),
			format(3, "h:mm AM/PM"),
			format(4, "[h]:mm:ss"),
			format(5, "yyyy-mm-dd h:mm"),
		]);
		expect([1, 2, 3, 4, 5].map((row) => book.displayText(S, row, 3))).toEqual([
			"7:00",
			"7:00:00",
			"7:00 AM",
			"7:00:00",
			"2026-02-01 0:00",
		]);
		// Reading them leaves no trace.
		expect(book.style(S, 1, 3).num_fmt).toBe("h:mm");
		expect(book.content(S, 1, 3)).toBe("=B1-A1");
	});

	it("shows a difference as days or as a length of time", () => {
		const show = (first: string, second: string, formula: string) => {
			const book = Workbook.create("t");
			book.apply([input([1, 1, first], [2, 1, second], [3, 1, formula])]);
			return book.displayText(S, 3, 1);
		};
		expect(show("2/3/2026", "1/31/2026", "=A1-A2")).toBe("3");
		expect(show("2026-01-31", "2026-02-03", "=A1-A2")).toBe("-3");
		expect(show("2/3/2026", "1/31/2026", "=A1-A2+1")).toBe("4");
		expect(show("2/3/2026", "1/31/2026", "=(A1-A2)*24")).toBe("72");
		expect(show("2/3/2026", "1/31/2026", "=DATE(2026,2,4)-$A$2")).toBe("4");
		expect(show("2/3/2026", "1/31/2026", "=Sheet1!A1-SUM(A2)")).toBe("3");
		expect(show("1/31/2026 2:05 PM", "Jan 31, 2026", "=A1-A2")).toBe("14:05");
		expect(show("2/2/2026 14:05:30", "1/31/2026 13:00", "=A1-A2")).toBe("49:05:30");
		expect(show("13:00", "6:00", "=A1-A2")).toBe("7:00");
		expect(show("5:30 PM", "9:00 AM", "=A1-A2")).toBe("8:30");
		expect(show("9:00", "17:31", "=A1-A2")).toBe("-8:31");
	});

	it("adds up more than a day", () => {
		const book = Workbook.create("t");
		book.apply([
			input(
				...[1, 2, 3].flatMap((row): [number, number, string][] => [
					[row, 1, "9:00"],
					[row, 2, "18:20"],
					[row, 3, `=B${row}-A${row}`],
				]),
				[4, 3, "=SUM(C1:C3)"],
				[5, 3, "=SUM(B1:B3)"],
				[6, 3, "=C4*2"],
				[7, 3, "=C1+C2+C3"],
				[8, 3, "=A1+C1"],
			),
		]);
		expect([1, 4, 5, 6, 7].map((row) => book.displayText(S, row, 3))).toEqual([
			"9:20",
			"28:00",
			"55:00",
			"56:00",
			"28:00",
		]);
		expect(book.displayText(S, 8, 3)).toBe("18:20");
	});

	it("still shows a date or time where the result is one", () => {
		const show = (first: string, formula: string) => {
			const book = Workbook.create("t");
			book.apply([input([1, 1, first], [2, 1, "0:30"], [3, 1, formula])]);
			return book.displayText(S, 3, 1);
		};
		expect(show("1/31/2026", "=A1+1")).toBe("2/01/2026");
		expect(show("1/31/2026", "=A1-7")).toBe("1/24/2026");
		expect(show("1/31/2026 13:00", "=A1-A2")).toBe("1/31/2026 12:30");
		expect(show("9:00 AM", "=A1+A2")).toBe("9:30 AM");
		expect(show("9:00 AM", "=A1-A2")).toBe("8:30 AM");
		expect(show("0:20", "=A1*3")).toBe("1:00");
	});

	it("keeps the format of a formula when a row it uses is deleted", () => {
		const book = Workbook.create("t");
		book.apply([
			input([1, 1, "$1"], [2, 1, "$2"], [3, 1, "$3"], [1, 2, "=SUM(A1:A3)"]),
			{ t: "style", sheet: S, area: area(1, 2), path: "num_fmt", value: "0.000" },
			{ t: "remove", sheet: S, axis: "row", at: 3, count: 1 },
		]);
		expect(book.content(S, 1, 2)).toBe("=SUM(A1:A2)");
		expect(book.displayText(S, 1, 2)).toBe("3.000");
	});

	it("keeps a chosen format that can show what was typed", () => {
		const book = Workbook.create("t");
		const format = (row: number, value: string): Op => ({
			t: "style",
			sheet: S,
			area: area(row, 1),
			path: "num_fmt",
			value,
		});
		book.apply([format(1, "h:mm:ss"), format(2, "yyyy-mm-dd"), format(3, "yyyy-mm-dd")]);
		book.apply([input([1, 1, "2:05 PM"], [2, 1, "Jan 31, 2026"], [3, 1, "2:05 PM"])]);
		expect([1, 2, 3].map((row) => book.displayText(S, row, 1))).toEqual([
			"14:05:00",
			"2026-01-31",
			"2:05 PM",
		]);
	});

	it("keeps what a format hides when cells are sorted, removed and typed over", () => {
		const book = Workbook.create("t");
		const block = area(1, 1, 2, 3);
		const style = (col: number, value: string): Op => ({
			t: "style",
			sheet: S,
			area: area(1, col, 2, 1),
			path: "num_fmt",
			value,
		});
		book.apply([
			input([1, 1, "46053.5"], [2, 1, "46020.25"], [1, 2, "46053"], [2, 2, "46020"]),
			input([1, 3, "0.123456789"], [2, 3, "0.987654321"]),
			...[style(1, "yyyy-mm-dd"), style(2, "mmmm yyyy"), style(3, "h:mm")],
		]);
		const before = describeWorkbook(book);
		const exact = [46053.5, 46053, 0.123456789, 46020.25, 46020, 0.987654321];
		expect(values(book, block)).toEqual(exact);
		const changes: Op[][] = [
			[{ t: "sort", sheet: S, area: block, order: [1, 0] }],
			[{ t: "remove", sheet: S, axis: "row", at: 1, count: 1 }],
			[input([1, 1, "x"], [1, 2, "x"], [1, 3, "x"])],
			[{ t: "merge", sheet: S, area: block }],
		];
		for (const ops of changes) {
			book.apply(book.applyInvertible(ops));
			expect(values(book, block)).toEqual(exact);
			expect(describeWorkbook(book)).toEqual(before);
		}
		book.apply([{ t: "sort", sheet: S, area: block, order: [1, 0] }]);
		expect(values(book, block)).toEqual([...exact.slice(3), ...exact.slice(0, 3)]);
	});

	it("offers a moment for editing, not a bare number", () => {
		const book = Workbook.create("t");
		const cells = input([1, 1, "46053.5"], [2, 1, "1/31/2026"], [3, 1, "=A1"], [4, 1, "'007"]);
		const date: Op = {
			t: "style",
			sheet: S,
			area: area(1, 1),
			path: "num_fmt",
			value: "yyyy-mm-dd",
		};
		book.apply([cells, date]);
		expect([1, 2, 3, 4].map((row) => book.editText(S, row, 1))).toEqual([
			"1/31/2026 12:00:00",
			"1/31/2026",
			"=A1",
			"'007",
		]);
	});

	afterEach(() => {
		setSystemTime();
	});
	it("calculates TODAY and NOW where the reader is", () => {
		setSystemTime(new Date("2026-12-22T22:15:00Z"));
		const source = Workbook.create("t");
		source.apply([input([1, 1, "=TODAY()"], [2, 1, "=NOW()"])]);
		const shown = (timeZone: string) => {
			const book = Workbook.load(source.snapshot(), { timeZone });
			return values(book, area(1, 1, 2, 1)).map((value) => Number(value));
		};
		const [today = 0, now = 0] = shown("Asia/Jakarta");
		expect(today).toBe(46379);
		expect(now).toBeCloseTo(46379 + 5.25 / 24, 6);
		expect(shown("America/New_York")[0]).toBe(46378);
		expect(shown("Not/AZone")[0]).toBe(46378);
	});
});

describe("formulas that fill several cells", () => {
	const column = (book: Workbook, col: number, rows = 4) =>
		Array.from({ length: rows }, (_, index) => book.displayText(S, index + 1, col));

	it("counts filled cells as used, but not as typed", () => {
		const book = Workbook.create("t");
		book.apply([input([2, 2, "=SEQUENCE(10,3)"])]);
		expect(book.extent(S)).toEqual({ rows: 2, cols: 2 });
		expect(book.used(S)).toEqual({ rows: 11, cols: 4 });
		book.apply([input([2, 2, "=SEQUENCE(1,3)"])]);
		expect(book.used(S)).toEqual({ rows: 2, cols: 4 });
		book.apply([input([2, 2, "5"], [20, 1, "x"])]);
		expect(book.used(S)).toEqual({ rows: 20, cols: 2 });
	});

	it("does not type their results back in", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "=SEQUENCE(4)"], [9, 1, "z"])]);
		expect([book.content(S, 2, 1), book.editText(S, 2, 1)]).toEqual(["", "2"]);
		book.apply(book.applyInvertible([{ t: "remove", sheet: S, axis: "row", at: 2, count: 1 }]));
		expect(column(book, 1)).toEqual(["1", "2", "3", "4"]);
	});
});

it("keeps text that looks like a number as text", () => {
	const model = new Model("t", "en", "UTC", "en");
	const plain = model.getCellStyle(0, 1, 1).style;
	["'00123", "'- milk"].forEach((text, index) => {
		model.setUserInput(0, index + 1, 1, text);
		// As in files: text, without the mark that is needed to type it.
		model.setSelectedCell(index + 1, 1);
		model.onPasteStyles([[plain]]);
	});
	const book = Workbook.load(Workbook.adopt(model.toBytes()).snapshot());
	book.apply([{ t: "sort", sheet: S, area: area(1, 1, 2, 1), order: [1, 0] }]);
	expect([1, 2].map((row) => book.cell(S, row, 1))).toMatchObject([
		{ text: "- milk", kind: "text" },
		{ text: "00123", kind: "text" },
	]);
});

describe("filters and SUBTOTAL", () => {
	const filter = (...hidden: string[]): Op => ({
		t: "filter",
		sheet: S,
		filter: { area: area(1, 1, 4, 2), columns: [{ col: 1, hidden }] },
	});
	const table = () => {
		const book = Workbook.create("t");
		const cells: [number, number, string][] = [
			[1, 1, "Fruit"],
			[1, 2, "Kg"],
			[2, 1, "Fig"],
			[2, 2, "1"],
			[3, 1, "Kiwi"],
			[3, 2, "2"],
			[4, 1, "Fig"],
			[4, 2, "4"],
			[1, 4, "=SUBTOTAL(9,B2:B4)"],
			[2, 4, "=SUBTOTAL(103,A2:A4)"],
			[3, 4, "=SUM(B2:B4)"],
		];
		book.apply([input(...cells)]);
		return book;
	};
	const shown = (book: Workbook) => [1, 2, 3].map((row) => book.displayText(S, row, 4));

	it("leaves out the rows a filter hides, and only those", () => {
		const book = table();
		expect(shown(book)).toEqual(["7", "3", "7"]);
		book.apply([filter("Fig")]);
		expect([...book.hiddenRows(S)]).toEqual([2, 4]);
		expect(shown(book)).toEqual(["2", "1", "7"]);
		book.apply([filter("Kiwi")]);
		expect(shown(book)).toEqual(["5", "2", "7"]);
		book.apply([filter()]);
		expect(shown(book)).toEqual(["7", "3", "7"]);
	});

	it("follows edits, new rows, undo and other sheets", () => {
		const book = table();
		const undo = book.applyInvertible([filter("Fig")]);
		book.apply([input([4, 1, "Plum"])]);
		expect(shown(book)).toEqual(["6", "2", "7"]);
		book.apply([{ t: "insert", sheet: S, axis: "row", at: 2, count: 1 }]);
		expect([...book.hiddenRows(S)]).toEqual([3]);
		expect(book.displayText(S, 1, 4)).toBe("6");
		book.apply([{ t: "addSheet" }]);
		const [, second] = book.sheets();
		if (!second) throw new Error("There is no second sheet");
		book.apply([{ t: "input", sheet: second.id, cells: [[1, 1, "=SUBTOTAL(9,Sheet1!B2:B5)"]] }]);
		expect(book.displayText(second.id, 1, 1)).toBe("6");
		book.apply(undo);
		expect(book.displayText(second.id, 1, 1)).toBe("7");
	});

	it("can filter by what SUBTOTAL itself shows", () => {
		const book = table();
		book.apply([input([2, 1, "=SUBTOTAL(9,B2:B4)"]), filter("7")]);
		expect([...book.hiddenRows(S)]).toEqual([2]);
		expect(book.displayText(S, 1, 4)).toBe("6");
	});

	it("is right in a copy that was just opened, and gone with its sheet", () => {
		const book = table();
		book.apply([filter("Fig")]);
		expect(shown(Workbook.load(book.snapshot()))).toEqual(["2", "1", "7"]);
		const other = Workbook.create("t");
		other.apply([{ t: "addSheet" }]);
		const last = () => other.sheets().at(-1)?.id ?? 0;
		const numbers = (): Op => ({
			t: "input",
			sheet: last(),
			cells: [
				[1, 1, "Kg"],
				[2, 1, "1"],
				[3, 1, "2"],
				[1, 3, "=SUBTOTAL(9,A2:A3)"],
			],
		});
		other.apply([
			numbers(),
			{
				t: "filter",
				sheet: last(),
				filter: { area: area(1, 1, 3, 1), columns: [{ col: 1, hidden: ["1"] }] },
			},
		]);
		expect(other.displayText(last(), 1, 3)).toBe("2");
		other.apply([{ t: "removeSheet", sheet: last() }, { t: "addSheet" }]);
		other.apply([numbers()]);
		expect(other.displayText(last(), 1, 3)).toBe("3");
	});

	it("shows times to the minute in TEXT, too", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "0:13"], [1, 2, '=TEXT(A1,"h:mm")'])]);
		expect(book.displayText(S, 1, 2)).toBe("0:13");
	});
});

describe("recalculating", () => {
	/** The kinds of change that calculate every formula again. */
	const calculatesAll = (book: Workbook, changes: Record<string, Op>) => {
		const everything = spyOn(Model.prototype, "evaluate");
		try {
			return Object.keys(changes).filter((kind) => {
				const op = changes[kind];
				everything.mockClear();
				if (op) book.apply([op]);
				return everything.mock.calls.length > 0;
			});
		} finally {
			everything.mockRestore();
		}
	};

	it("leaves formulas alone that a change cannot affect", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "1"], [1, 2, "=A1*2"], [2, 2, "=B1+1"], [5, 1, "=SUM(B1:B4)"])]);
		const style = book.plainStyle(S);
		const link = { type: "External", target: "https://example.org" } as const;
		const rule = { type: "Formula", formula: "=$A1>3", format: {}, stop_if_true: false } as const;
		const changes: Record<string, Op> = {
			typing: input([1, 1, "4"]),
			"a new formula": input([3, 2, "=B2*2"]),
			clearing: input([4, 1, ""]),
			style: { t: "style", sheet: S, area: area(1, 1), path: "font.b", value: "true" },
			paint: { t: "paint", sheet: S, row: 1, col: 1, palette: [style], grid: [[0]] },
			border: { t: "border", sheet: S, area: area(1, 1), kind: "All", color: "#000000" },
			size: { t: "size", sheet: S, axis: "row", from: 1, to: 2, px: 50 },
			freeze: { t: "freeze", sheet: S, axis: "row", count: 1 },
			link: { t: "link", sheet: S, cells: [[7, 1, link]] },
			rule: { t: "rule", sheet: S, rule: { id: "r", areas: [area(1, 1, 3, 2)], rule } },
		};
		expect(calculatesAll(book, changes)).toEqual([]);
		const shown = [1, 2, 3].map((row) => book.displayText(S, row, 2));
		expect([...shown, book.displayText(S, 5, 1)]).toEqual(["8", "9", "18", "35"]);
	});

	it("calculates everything after a change that can affect anything", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "1"], [2, 1, "2"], [4, 1, "=SUBTOTAL(109,A1:A3)"])]);
		const changes: Record<string, Op> = {
			insert: { t: "insert", sheet: S, axis: "row", at: 1, count: 1 },
			remove: { t: "remove", sheet: S, axis: "row", at: 1, count: 1 },
			hide: { t: "hide", sheet: S, axis: "row", from: 1, to: 1, hidden: true },
			merge: { t: "merge", sheet: S, area: area(1, 3, 2, 2) },
			sort: { t: "sort", sheet: S, area: area(1, 1, 2), order: [1, 0] },
			name: { t: "name", name: "price", formula: "Sheet1!$A$1" },
			settings: { t: "settings", settings: { locale: "de" } },
			addSheet: { t: "addSheet" },
		};
		expect(calculatesAll(book, changes)).toEqual(Object.keys(changes));
	});

	it("updates what rules color", () => {
		const book = Workbook.create("t");
		const format = { fill: { color: "#ff0000" } };
		const rule = { type: "Formula", formula: "=$B1>3", format, stop_if_true: false } as const;
		book.apply([
			input([1, 1, "1"], [1, 2, "=A1*2"]),
			{ t: "rule", sheet: S, rule: { id: "r", areas: [area(1, 3)], rule } },
		]);
		const color = () => book.cell(S, 1, 3).style.style.fill?.color;
		const before = color();
		book.apply([input([1, 1, "2"])]);
		expect(color()).not.toEqual(before);
		book.apply([input([1, 1, "1"])]);
		expect(color()).toEqual(before);
	});

	it("notices the cells that a formula comes to fill", () => {
		const book = Workbook.create("t");
		book.apply([input([1, 1, "2"], [1, 2, "=SEQUENCE(A1)"], [1, 3, "=SUM(B1:B9)"])]);
		expect(book.used(S)).toEqual({ rows: 2, cols: 3 });
		book.apply([input([1, 1, "4"])]);
		expect(book.displayText(S, 1, 3)).toBe("10");
		expect(book.used(S)).toEqual({ rows: 4, cols: 3 });
		book.apply([input([1, 1, "1"])]);
		expect(book.displayText(S, 1, 3)).toBe("1");
		expect(book.used(S)).toEqual({ rows: 1, cols: 3 });
	});
});
