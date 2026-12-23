import { beforeAll, describe, expect, it } from "bun:test";
import { type CellInput, type Op, type StylePath, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { copyCells, pasteCells } from "./clipboard";
import { writeHtml } from "./copiedHtml";
import { isFrom, readCopied, writeCopied } from "./transfer";

beforeAll(initTestEngine);

const S = 1;
const NONE: ReadonlySet<number> = new Set();
const area = (row: number, col: number, rows: number, cols: number) => ({ row, col, rows, cols });
function sheet(rows: string[][]): Workbook {
	const book = Workbook.create("t", { timeZone: "UTC" });
	const cells = rows.flatMap((texts, r) => texts.map((text, c): CellInput => [r + 1, c + 1, text]));
	book.apply([{ t: "input", sheet: S, cells }]);
	return book;
}
const style = (row: number, col: number, path: StylePath, value: string): Op => ({
	t: "style",
	sheet: S,
	area: area(row, col, 1, 1),
	path,
	value,
});
function copy(book: Workbook, rows: number, cols: number) {
	const copied = copyCells(book, S, area(1, 1, rows, cols), false, NONE);
	if (!copied) throw new Error("Nothing was copied");
	return copied;
}

describe("copying to another spreadsheet", () => {
	it("keeps formulas, formatting and merged cells", () => {
		const book = sheet([
			["Total", ""],
			["12.5%", "=A2*2"],
		]);
		book.apply([
			style(1, 1, "font.b", "true"),
			style(2, 2, "num_fmt", "0.00%"),
			{ t: "merge", sheet: S, area: area(1, 1, 1, 2) },
			{ t: "link", sheet: S, cells: [[1, 1, { type: "Internal", location: "Sheet1!A2" }]] },
		]);
		const copied = copy(book, 2, 2);
		const data = writeCopied(copied);
		expect(isFrom(copied, { text: "", html: "", data })).toBe(true);
		const read = readCopied(data, false);
		if (read.isErr()) throw read.error;
		const other = Workbook.create("u", { timeZone: "UTC" });
		other.apply(pasteCells(read.value, other, S, area(5, 3, 1, 1), NONE)?.ops ?? []);
		expect(other.content(S, 6, 4)).toBe("=C6*2");
		expect(other.displayText(S, 6, 4)).toBe("25.00%");
		expect(other.style(S, 5, 3).font.b).toBe(true);
		expect(other.merges(S)).toEqual([area(5, 3, 1, 2)]);
		expect(other.link(S, 5, 3)).toEqual({ type: "Internal", location: "Sheet1!A2" });

		const values = readCopied(data, true);
		expect(values.isOk() && values.value).toEqual({
			contents: [
				["Total", ""],
				["0.125", "0.25"],
			],
		});
	});

	it("refuses data that is not what it should be", () => {
		const good = JSON.parse(writeCopied(copy(sheet([["a"]]), 1, 1)).split("\n")[1] ?? "");
		const changes = [
			{ contents: "a" },
			{ contents: [] },
			{ contents: [["a", "b"]] },
			{ contents: [[7]] },
			{ values: [["a"], ["b"]] },
			{ paint: { palette: [], grid: [[0]] } },
			{ paint: { palette: good.paint.palette, grid: [[0, 0]] } },
			{ paint: { palette: good.paint.palette, grid: [[4]] } },
			{ merges: [area(0, 0, 9, 9)] },
			{ merges: [area(-1, 0, 1, 1)] },
			{ merges: "x" },
			{ links: "x" },
			{ links: [[0, 0, { type: "External" }]] },
			{ links: [[0.5, 0, null]] },
			{ rows: ["1"] },
			{ col: 0.5 },
		];
		expect(readCopied(`id\n${JSON.stringify(good)}`, false).isOk()).toBe(true);
		for (const change of changes) {
			const data = `id\n${JSON.stringify({ ...good, ...change })}`;
			expect([change, readCopied(data, false).isErr()]).toEqual([change, true]);
		}
		expect(readCopied("id\n{", false).isErr()).toBe(true);
		expect(readCopied("null", false).isErr()).toBe(true);
	});
});

describe("telling whether the clipboard still holds what was copied", () => {
	const copied = () => copy(sheet([["5"]]), 1, 1);
	it("goes by our data, or by the mark in the table", () => {
		const own = copied();
		expect(isFrom(own, { text: "x", html: "", data: writeCopied(own) })).toBe(true);
		expect(isFrom(own, { text: "x", html: `<table data-copied="${own.id}">`, data: "" })).toBe(
			true,
		);
		expect(isFrom(own, { text: "5", html: "", data: writeCopied(copied()) })).toBe(false);
	});
	it("doesn't mistake the same text from elsewhere for it", () => {
		expect(isFrom(copied(), { text: "5", html: "<b>5</b>", data: "" })).toBe(false);
		// Pasting as plain text hands over nothing but the text.
		expect(isFrom(copied(), { text: "5", html: "", data: "" })).toBe(true);
		expect(isFrom(copied(), { text: "6", html: "", data: "" })).toBe(false);
	});
});

describe("the table other apps get", () => {
	it("has values, formats and formulas in the way Google Sheets writes them", () => {
		const book = sheet([["1234.5", "=A1*2", "'007", "TRUE", "=1/0", "=Z9"]]);
		book.apply([style(1, 1, "num_fmt", "#,##0.00"), style(1, 2, "num_fmt", "#,##0.00")]);
		const html = writeHtml(copy(book, 1, 6), book) ?? "";
		const cells = [...html.matchAll(/<td([^>]*)>([^<]*)</g)].map(([, attributes = "", text]) => {
			const read = (name: string) =>
				new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1]?.replaceAll("&quot;", '"');
			const json = (name: string) => JSON.parse(read(name) ?? "null");
			return [
				text,
				json("data-sheets-value"),
				json("data-sheets-numberformat"),
				read("data-sheets-formula"),
			];
		});
		expect(cells).toEqual([
			["1,234.50", { 1: 3, 3: 1234.5 }, { 1: 2, 2: "#,##0.00", 3: 1 }, undefined],
			["2,469.00", { 1: 3, 3: 2469 }, { 1: 2, 2: "#,##0.00", 3: 1 }, "=R[0]C[-1]*2"],
			["007", { 1: 2, 2: "007", 6: 1 }, null, undefined],
			["TRUE", { 1: 4, 4: 1 }, null, undefined],
			["#DIV/0!", null, null, undefined],
			["0", { 1: 3, 3: 0 }, null, undefined],
		]);
		expect(html).toContain("<google-sheets-html-origin>");
	});

	it("shows cells as they look here, and nothing in them as markup", () => {
		const book = sheet([["<img src=x onerror=alert(1)>\n& more", "5"], ["Wide"]]);
		book.apply([
			style(1, 1, "font.b", "true"),
			style(1, 1, "font.color", "#ff0000"),
			style(1, 1, "fill.color", "#ffff00"),
			style(1, 1, "font.size", "18"),
			style(1, 1, "alignment.horizontal", "center"),
			{ t: "border", sheet: S, area: area(1, 1, 1, 1), kind: "Bottom", color: "#0000ff" },
			{ t: "merge", sheet: S, area: area(2, 1, 1, 2) },
		]);
		const html = writeHtml(copy(book, 2, 2), book) ?? "";
		expect(html).not.toContain("<img");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;<br>&amp; more</td>");
		const [, css = ""] = /<td style="([^"]*)"/.exec(html) ?? [];
		expect(css.toLowerCase().split(";").sort()).toEqual([
			"background-color:#ffff00",
			"border-bottom:1px solid #0000ff",
			"color:#ff0000",
			"font-size:18pt",
			"font-weight:bold",
			"text-align:center",
		]);
		expect(html).toContain('colspan="2"');
		expect(html.match(/<td/g)?.length).toBe(3);
	});
});
