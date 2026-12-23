import { beforeAll, describe, expect, it } from "bun:test";
import type { Area, CellInput, CopiedBlock, Link, Op, RuleInput, Settings } from "./index";
import {
	copyRules,
	decodeSnapshot,
	encodeSnapshot,
	isFormula,
	linkText,
	parseOps,
	readLink,
	safeTarget,
	Workbook,
} from "./index";
import { describeWorkbook, initTestEngine } from "./testing";

beforeAll(initTestEngine);

const S = 1;
const input = (...cells: CellInput[]): Op => ({ t: "input", sheet: S, cells });
const area = (row: number, col: number, rows = 1, cols = 1) => ({ row, col, rows, cols });
const insert = (axis: "row" | "col", at: number, count = 1, sheet = S): Op => ({
	t: "insert",
	sheet,
	axis,
	at,
	count,
});
const remove = (axis: "row" | "col", at: number, count = 1, sheet = S): Op => ({
	t: "remove",
	sheet,
	axis,
	at,
	count,
});

/** Applies operations as they arrive from the network, and checks that undo and redo are exact. */
function change(book: Workbook, ...ops: Op[]): void {
	const sent = parseOps(JSON.parse(JSON.stringify(ops))).unwrap();
	expect(sent).toEqual(ops);
	const before = describeWorkbook(book);
	const inverse = book.applyInvertible(sent);
	const after = describeWorkbook(book);
	const again = book.applyInvertible(parseOps(JSON.parse(JSON.stringify(inverse))).unwrap());
	expect(describeWorkbook(book)).toEqual(before);
	book.apply(again);
	expect(describeWorkbook(book)).toEqual(after);
}

function bookWith(...ops: Op[]): Workbook {
	const book = Workbook.create("t", { timeZone: "UTC" });
	book.apply(ops);
	return book;
}

describe("hidden rows and columns", () => {
	const hide = (axis: "row" | "col", from: number, to: number, hidden = true): Op => ({
		t: "hide",
		sheet: S,
		axis,
		from,
		to,
		hidden,
	});
	const size = (row: number, px: number): Op => ({
		t: "size",
		sheet: S,
		axis: "row",
		from: row,
		to: row,
		px,
	});
	const hiddenRows = (book: Workbook) =>
		Array.from({ length: 10 }, (_, i) => i + 1).filter((row) => book.isHidden(S, "row", row));

	it("keep their size and come back with it", () => {
		const book = bookWith(size(3, 50));
		change(book, hide("row", 3, 4));
		expect(hiddenRows(book)).toEqual([3, 4]);
		change(book, size(3, 70));
		expect(hiddenRows(book)).toEqual([3, 4]);
		change(book, hide("row", 1, 9, false));
		expect(hiddenRows(book)).toEqual([]);
		expect(book.size(S, "row", 3)).toBe(70);
		change(book, hide("col", 2, 2));
		expect(book.isHidden(S, "col", 2)).toBe(true);
	});

	it("move with inserted rows, and return when they were removed", () => {
		const book = bookWith(size(4, 50), hide("row", 4, 5));
		change(book, insert("row", 2, 2));
		expect(hiddenRows(book)).toEqual([6, 7]);
		change(book, remove("row", 5, 2));
		expect(hiddenRows(book)).toEqual([5]);
	});

	it("are left out by SUBTOTAL only when it is asked to", () => {
		const totals = input([1, 2, "=SUBTOTAL(9,A1:A2)"], [2, 2, "=SUBTOTAL(109,A1:A2)"]);
		const book = bookWith(input([1, 1, "1"], [2, 1, "2"]), totals, hide("row", 2, 2));
		expect([book.displayText(S, 1, 2), book.displayText(S, 2, 2)]).toEqual(["3", "1"]);
	});
});

describe("links", () => {
	const web = (target = "https://example.com"): Link => ({ type: "External", target });
	const place = (location: string): Link => ({ type: "Internal", location });
	const link = (row: number, col: number, to: Link | null): Op => ({
		t: "link",
		sheet: S,
		cells: [[row, col, to]],
	});

	it("give a cell their look, and take it with them", () => {
		const book = bookWith(input([1, 1, "Read me"]));
		const plain = book.style(S, 1, 1);
		change(book, link(1, 1, web()));
		expect(book.link(S, 1, 1)).toEqual(web());
		expect(book.style(S, 1, 1).font.u).toBe(true);
		expect(book.content(S, 1, 1)).toBe("Read me");
		change(book, link(1, 1, null));
		expect(book.link(S, 1, 1)).toBeUndefined();
		expect(book.style(S, 1, 1).font.u).toBe(plain.font.u);
		expect(book.color(book.style(S, 1, 1).font.color)).toBe(book.color(plain.font.color));
	});

	it("leave the look of a cell that already looked like one, once undone", () => {
		const book = bookWith(link(1, 1, { type: "External", target: "https://example.com" }));
		const look = { ...book.capturePaint(S, area(1, 1)), row: 5 };
		book.apply([look, { ...look, row: 6 }, input([6, 1, "text"])]);
		change(book, link(5, 1, { type: "External", target: "https://example.org" }));
		change(book, input([6, 1, "https://example.org"]));
	});

	it("come with typed addresses, and go with the text", () => {
		const book = bookWith();
		change(book, input([1, 1, "https://example.com/a"], [2, 1, "ada@example.com"]));
		expect(book.link(S, 1, 1)).toEqual(web("https://example.com/a"));
		expect(book.link(S, 2, 1)).toEqual(web("mailto:ada@example.com"));
		change(book, input([1, 1, ""]));
		expect(book.link(S, 1, 1)).toBeUndefined();
		expect(book.style(S, 1, 1).font.u ?? false).toBe(false);
	});

	it("stay off an address somebody took the link off", () => {
		const book = bookWith(input([1, 1, "https://example.com"]), link(1, 1, null));
		book.apply([{ t: "style", sheet: S, area: area(1, 1), path: "font.color", value: "#ff0000" }]);
		change(book, input([1, 1, "7"]));
		change(book, remove("row", 1));
		book.apply([input([3, 1, "https://example.com"]), link(3, 1, null)]);
		change(book, { t: "merge", sheet: S, area: area(3, 1, 2, 2) });
	});

	it("go with their row when it is sorted", () => {
		const book = bookWith(input([1, 1, "c"], [2, 1, "https://example.com"], [3, 1, "a"]));
		book.apply([link(3, 1, place("Sheet1!B9")), link(1, 1, web("https://c.example"))]);
		change(book, { t: "sort", sheet: S, area: area(1, 1, 3), order: [2, 0, 1] });
		const links = [1, 2, 3].map((row) => book.link(S, row, 1));
		expect(links).toEqual([place("Sheet1!B9"), web("https://c.example"), web()]);
	});

	it("follow the cells they lead to", () => {
		const book = bookWith(input([1, 1, "x"], [2, 1, "y"]), { t: "addSheet" });
		book.apply([link(1, 1, place("Sheet1!A5")), link(2, 1, place("Sheet2!B2:C9"))]);
		change(book, insert("row", 3, 2));
		expect(book.link(S, 1, 1)).toEqual(place("Sheet1!A7"));
		change(book, { t: "renameSheet", sheet: 2, name: "My data" });
		expect(book.link(S, 2, 1)).toEqual(place("'My data'!B2:C9"));
		change(book, remove("col", 3, 1, 2));
		expect(book.link(S, 2, 1)).toEqual(place("'My data'!B2:B9"));
		change(book, remove("row", 7));
		expect(book.link(S, 1, 1)).toEqual(place("#REF!"));
	});
});

describe("typed link addresses", () => {
	const web = (target: string): Link => ({ type: "External", target });
	const place = (location: string): Link => ({ type: "Internal", location });
	it.each([
		["example.com", web("https://example.com")],
		[" https://example.com/a?b=c#d ", web("https://example.com/a?b=c#d")],
		["localhost:3000/x", web("https://localhost:3000/x")],
		["ada@example.com", web("mailto:ada@example.com")],
		["#Sheet1!A5", place("Sheet1!A5")],
		["B2:C9", place("B2:C9")],
		["'My sheet'!A1", place("'My sheet'!A1")],
	])("reads %j", (typed, link) => {
		expect(readLink(typed)).toEqual(link);
		expect(readLink(linkText(link))).toEqual(link);
	});
	it.each(["", "two words", "javascript:alert(1)", "file:///etc", "data:text/html,x", "word"])(
		"refuses %j",
		(typed) => {
			expect(readLink(typed)).toBeUndefined();
		},
	);
	it("only opens addresses that cannot run code", () => {
		expect(safeTarget(web(" https://example.com "))).toBe("https://example.com");
		expect(safeTarget(web("javascript:alert(1)"))).toBeUndefined();
		expect(safeTarget(web("\u0001javascript:alert(1)"))).toBeUndefined();
	});
});

describe("names", () => {
	const name = (known: string, formula: string | null, rename?: string): Op => ({
		t: "name",
		name: known,
		formula,
		...(rename === undefined ? {} : { rename }),
	});

	it("can be used in formulas, renamed and deleted", () => {
		const book = bookWith(input([1, 1, "7"], [1, 2, "=price*2"]));
		change(book, name("price", "Sheet1!$A$1"));
		expect(book.displayText(S, 1, 2)).toBe("14");
		change(book, name("Price", "Sheet1!$A$1", "cost"));
		expect(book.content(S, 1, 2)).toBe("=cost*2");
		expect(book.displayText(S, 1, 2)).toBe("14");
		change(book, name("cost", null));
		expect(book.displayText(S, 1, 2)).toBe("#NAME?");
		change(book, name("gone", null));
		expect(book.names()).toEqual([]);
	});

	it("keep standing for the same cells", () => {
		const book = bookWith(input([1, 1, "7"], [2, 1, "5"]), { t: "addSheet" });
		book.apply([name("price", "Sheet1!$A$1:$A$2"), name("rate", "0.2")]);
		book.apply([input([9, 2, "=SUM(price)"])]);
		change(book, insert("row", 1));
		expect(book.names()).toEqual([
			{ name: "price", formula: "Sheet1!$A$2:$A$3" },
			{ name: "rate", formula: "0.2" },
		]);
		expect(book.displayText(S, 10, 2)).toBe("12");
		change(book, remove("row", 2));
		expect(book.displayText(S, 9, 2)).toBe("5");
		change(book, remove("row", 1, 3));
		expect(book.names()[0]?.formula).toBe("#REF!");
		change(book, insert("row", 1, 1, 2));
	});

	it("follow a renamed sheet", () => {
		const book = bookWith(name("price", "Sheet1!$A$1"));
		change(book, { t: "renameSheet", sheet: S, name: "My data" });
		expect(book.names()).toEqual([{ name: "price", formula: "'My data'!$A$1" }]);
	});

	it("cannot look like cells or have spaces", () => {
		const book = bookWith(name("price", "Sheet1!$A$1"));
		const possible = ["price", "PRICE", "_x", "x.y", "a b", "A1", "R1C1", "1a", ""];
		const good = possible.filter((text) => book.canBeName(text));
		expect(good).toEqual(["price", "PRICE", "_x", "x.y"]);
	});
});

describe("conditional formatting", () => {
	const format = (color: string) => ({ fill: { color } });
	const formula = (text: string, color = "#ff0000"): RuleInput => ({
		type: "Formula",
		formula: text,
		format: format(color),
		stop_if_true: false,
	});
	const rule = (id: string, held: RuleInput, areas = [area(1, 1, 9)], at?: number): Op => ({
		t: "rule",
		sheet: S,
		rule: { id, areas, rule: held },
		...(at === undefined ? {} : { at }),
	});
	const numbers = input(...Array.from({ length: 9 }, (_, i): CellInput => [i + 1, 1, `${i + 1}`]));
	const letters: Record<string, string> = { "#ff0000": "r", "#00ff00": "g" };
	/** One letter for the colour of each cell of a column. */
	const filled = (book: Workbook, col = 1) =>
		Array.from({ length: 12 }, (_, i) => {
			const color = book.color(book.shownStyle(S, i + 1, col).fill.color) ?? "";
			return letters[color.toLowerCase()] ?? "-";
		}).join("");

	it("colours cells, and the first rule wins", () => {
		const book = bookWith(numbers);
		change(book, rule("a", formula("=A1>5")));
		expect(filled(book)).toBe("-----rrrr---");
		change(book, rule("b", formula("=A1>7", "#00ff00")));
		expect(filled(book)).toBe("-----rrrr---");
		change(book, rule("b", formula("=A1>7", "#00ff00"), undefined, 0));
		expect(filled(book)).toBe("-----rrgg---");
		expect(book.extras(S).rules.map(({ id }) => id)).toEqual(["b", "a"]);
		change(book, { t: "removeRule", sheet: S, id: "b" });
		expect(filled(book)).toBe("-----rrrr---");
		change(book, input([1, 1, "6"]));
		expect(filled(book)).toBe("r----rrrr---");
	});

	it("moves with its cells, even when the first of them goes", () => {
		const book = bookWith(numbers, rule("a", formula("=$A2>4"), [area(2, 1, 8, 2)]));
		expect(filled(book)).toBe("----rrrrr---");
		change(book, insert("row", 1));
		expect(filled(book)).toBe("-----rrrrr--");
		change(book, insert("row", 5));
		expect(filled(book)).toBe("------rrrrr-");
		change(book, remove("row", 3, 2));
		expect(filled(book)).toBe("----rrrrr---");
		expect(book.extras(S).rules[0]?.rule).toMatchObject({ formula: "=$A3>4" });
		change(book, insert("col", 1));
		expect(filled(book, 2)).toBe("----rrrrr---");
		change(book, remove("row", 1, 20));
		expect(book.extras(S).rules).toEqual([]);
	});

	it("follows renamed sheets and names", () => {
		const book = bookWith(numbers, { t: "name", name: "limit", formula: "Sheet1!$A$5" });
		book.apply([{ t: "addSheet" }, rule("a", formula("=A1>limit+Sheet2!$A$1"))]);
		expect(filled(book)).toBe("-----rrrr---");
		change(book, { t: "renameSheet", sheet: 2, name: "More" });
		change(book, { t: "name", name: "limit", formula: "Sheet1!$A$5", rename: "most" });
		change(book, insert("row", 1, 1, 2));
		expect(book.extras(S).rules[0]?.rule).toMatchObject({ formula: "=A1>most+More!$A$2" });
		expect(filled(book)).toBe("-----rrrr---");
		change(book, remove("row", 2, 1, 2));
	});

	it("is read from documents that only have it in the engine's bytes", () => {
		const thresholds = [
			{ cfvo: "Min" as const, color: "#ff0000" },
			{ cfvo: "Max" as const, color: "#00ff00" },
		];
		const text: RuleInput = {
			type: "Text",
			operator: "Contains",
			value: "x",
			format: { font: { b: true } },
			stop_if_true: false,
		};
		const book = bookWith(numbers, rule("a", formula("=A1>5")));
		book.apply([rule("b", { type: "ColorScale", thresholds }), rule("c", text)]);
		const { bytes, extents } = book.snapshot();
		const copy = Workbook.load({ bytes, extents });
		const plain = (from: Workbook) =>
			from.extras(S).rules.map((held) => [held.areas, JSON.parse(JSON.stringify(held.rule))]);
		expect(plain(copy)).toMatchObject(plain(book));
		expect(filled(copy)).toBe("r----rrrr---");
		expect(copy.extras(S).rules.map(({ id }) => id)).toEqual(["r1", "r2", "r3"]);
		change(copy, { t: "removeRule", sheet: S, id: "r1" });
		expect(filled(copy)).toBe("r-------g---");
	});

	describe("copied with cells", () => {
		/** Values that are above 5 in the first three rows of every column. */
		const values = ["6", "7", "8", "1"].flatMap((text, i) =>
			Array.from({ length: 6 }, (_, c): CellInput => [i + 1, c + 1, text]),
		);
		const start = (areas: Area[], how = formula("=A1>5")) =>
			bookWith(input(...values), rule("a", how, areas));
		function copy(book: Workbook, block: CopiedBlock): Workbook {
			let count = 0;
			const own = { sheet: S, rules: book.extras(S).rules };
			change(book, ...copyRules(own, own, block, () => `new ${++count}`));
			return book;
		}

		it("lets a rule grow, and its formula mean the same", () => {
			const book = copy(start([area(1, 1, 12)]), { from: area(1, 1, 4), to: area(1, 2, 4) });
			expect([filled(book), filled(book, 2)]).toEqual(["rrr---------", "rrr---------"]);
			expect(book.extras(S).rules.map(({ areas }) => areas)).toEqual([
				[area(1, 1, 12), area(1, 2, 4)],
			]);
		});
		it("repeats a part of the cells, and all of them without gaps", () => {
			const book = copy(start([area(2, 1)]), { from: area(1, 1, 2), to: area(1, 3, 4) });
			expect(book.extras(S).rules[0]?.areas).toEqual([area(2, 1), area(2, 3), area(4, 3)]);
			const all = copy(start([area(1, 1)]), { from: area(1, 1), to: area(1, 1, 90_000, 3) });
			expect(all.extras(S).rules[0]?.areas).toEqual([area(1, 1, 90_000, 3)]);
		});
		it("keeps repeats in step with the cells they continue", () => {
			// Filling rows 5 and 6 upwards, so that row 4 is like row 6.
			const book = copy(start([area(6, 1)], formula("=A6>5")), {
				from: area(5, 1, 2),
				to: area(1, 1, 6),
				start: { row: 5, col: 1 },
			});
			expect(book.extras(S).rules[0]?.areas).toEqual([area(2, 1), area(4, 1), area(6, 1)]);
		});
		it("stays where it is if its formula cannot follow", () => {
			const book = start([area(6, 1)], formula("=A1>5"));
			copy(book, { from: area(6, 1), to: area(3, 1, 4) });
			expect(book.extras(S).rules[0]?.areas).toEqual([area(6, 1)]);
		});
		it("moves with cells that were cut", () => {
			const book = copy(start([area(1, 1, 3)]), {
				from: area(1, 1, 2),
				to: area(1, 4, 2),
				cut: true,
			});
			expect([filled(book), filled(book, 4)]).toEqual(["--r---------", "rr----------"]);
		});
		it("goes from cells that are replaced by others", () => {
			const book = copy(start([area(1, 1, 3)]), { from: area(1, 5, 2), to: area(1, 1, 2) });
			expect(filled(book)).toBe("--r---------");
		});
		it("becomes a rule of its own on another sheet", () => {
			const book = start([area(1, 1, 3)]);
			change(book, { t: "input", sheet: S, cells: [[1, 1, "9"]] });
			book.apply([{ t: "addSheet" }, { t: "input", sheet: 2, cells: [[4, 2, "9"]] }]);
			const target = { sheet: 2, rules: book.extras(2).rules };
			const source = { sheet: S, rules: book.extras(S).rules };
			const block = { from: area(1, 1), to: area(4, 2) };
			book.apply(copyRules(source, target, block, () => "copy"));
			expect(book.extras(2).rules.map(({ id, areas }) => [id, areas])).toEqual([
				["copy", [area(4, 2)]],
			]);
			expect(book.color(book.shownStyle(2, 4, 2).fill.color)).toBe("#ff0000");
		});
	});

	it("comes along with a copy of the sheet", () => {
		const book = bookWith(numbers, rule("a", formula("=A1>5")), { t: "duplicateSheet", sheet: S });
		const id = book.sheets()[1]?.id ?? 0;
		expect(book.color(book.shownStyle(id, 7, 1).fill.color)).toBe("#ff0000");
		book.apply([{ t: "removeRule", sheet: id, id: "a" }]);
		expect(book.color(book.shownStyle(id, 7, 1).fill.color)).not.toBe("#ff0000");
		expect(filled(book)).toBe("-----rrrr---");
	});

	it("can tell a formula with a mistake from one with a bad result", () => {
		for (const fine of ["=A1>2", "=1/0", '=$A1="x"', "=nobody", "=AND(A1>1,B1<2)"]) {
			expect([fine, isFormula(fine)]).toEqual([fine, true]);
		}
		for (const wrong of ["", "A1>2", "=A1>", "=SUM("]) {
			expect([wrong, isFormula(wrong)]).toEqual([wrong, false]);
		}
	});

	it("refuses rules the engine cannot read", () => {
		const book = bookWith(numbers);
		const bad = { type: "CellIs", format: format("#ff0000") } as unknown as RuleInput;
		expect(() => book.apply([rule("a", bad)])).toThrow();
		expect(parseOps([rule("a", { type: "Nope" } as unknown as RuleInput)]).isErr()).toBe(true);
	});
});

describe("settings", () => {
	const settings = (held: Settings): Op => ({ t: "settings", settings: held });
	const column = (book: Workbook, read: "displayText" | "content" | "editText", rows: number) =>
		Array.from({ length: rows }, (_, i) => book[read](S, i + 1, 1));

	it("show numbers and dates as in the locale, and change no cell", () => {
		const text = '=TEXT(A1,"#,##0.00")';
		const book = bookWith(
			input([1, 1, "1234.5"], [2, 1, "=A1/3"], [3, 1, text], [4, 1, "1/31/2026"]),
			{ t: "style", sheet: S, area: area(4, 1), path: "num_fmt", value: "d mmmm yyyy" },
		);
		change(book, settings({ locale: "de", timeZone: "Europe/Berlin" }));
		const shown = ["1234,5", "411,5", "1.234,50", "31 Januar 2026"];
		expect(column(book, "displayText", 4)).toEqual(shown);
		expect(column(book, "content", 3)).toEqual(["1234.5", "=A1/3", text]);
		const edited = ["1234,5", "=A1/3", '=TEXT(A1;"#,##0.00")', "31.1.2026"];
		expect(column(book, "editText", 4)).toEqual(edited);
		expect(book.values(S, area(1, 1, 2)).flat()).toEqual([
			{ kind: "number", number: 1234.5 },
			{ kind: "number", number: 411.5 },
		]);
	});

	it("are kept with the document", () => {
		const book = bookWith(settings({ locale: "fr", timeZone: "Asia/Tokyo" }), input([1, 1, "1.5"]));
		const stored = encodeSnapshot({ ...book.snapshot(), revision: 3 });
		const copy = Workbook.load(decodeSnapshot(stored.buffer));
		expect(copy.settings).toEqual({ locale: "fr", timeZone: "Asia/Tokyo" });
		expect(copy.displayText(S, 1, 1)).toBe("1,5");
		copy.apply([settings({})]);
		expect("settings" in copy.snapshot()).toBe(false);
		expect(copy.displayText(S, 1, 1)).toBe("1.5");
	});

	it("give formulas for dates the format of the locale, on the server as well", () => {
		for (const evaluate of [true, false]) {
			const book = Workbook.create("t", { evaluate });
			book.apply([settings({ locale: "de" }), input([1, 1, "=TODAY()"])]);
			expect(book.style(S, 1, 1).num_fmt).toBe("dd.mm.yyyy");
		}
	});

	it("refuses a locale nobody knows", () => {
		expect(() => bookWith(settings({ locale: "tlh" }))).toThrow();
	});

	it("shows a typed date as it was typed, unless the cell shows dates already", () => {
		const book = bookWith(input([2, 1, "2026-01-05"]));
		change(book, input([1, 1, "46053", "d.m.yyyy"], [2, 1, "46053", "d.m.yyyy"]));
		expect(column(book, "displayText", 2)).toEqual(["31.1.2026", "2026-01-31"]);
	});
});
