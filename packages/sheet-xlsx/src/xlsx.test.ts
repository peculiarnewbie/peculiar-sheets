import { beforeAll, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../sheet-core/src/testing";
import init, { exportXlsx, importXlsx } from "../pkg/sheet_xlsx";
import { makeXlsx } from "./testing";

beforeAll(async () => {
	await initTestEngine();
	await init({
		module_or_path: readFileSync(
			fileURLToPath(new URL("../pkg/sheet_xlsx_bg.wasm", import.meta.url)),
		),
	});
});

it("round-trips contents, formulas, formats, merges and sizes", () => {
	const book = Workbook.create("Book");
	const sheet = book.sheets()[0]?.id ?? 1;
	const area = { row: 1, col: 1, rows: 1, cols: 2 };
	const ops: Op[] = [
		{
			t: "input",
			sheet,
			cells: [
				[1, 1, "Tea, “green”"],
				[2, 1, "4.5"],
				[2, 2, "=A2*2"],
			],
		},
		{ t: "style", sheet, area, path: "font.b", value: "true" },
		{ t: "style", sheet, area, path: "fill.color", value: "#ffcc00" },
		{ t: "merge", sheet, area },
		{ t: "size", sheet, axis: "col", from: 1, to: 1, px: 200 },
	];
	book.apply(ops);
	const file = exportXlsx(book.snapshot().bytes);
	expect(String.fromCharCode(...file.slice(0, 2))).toBe("PK");

	const imported = importXlsx(file);
	expect([imported.dropped, imported.revealed]).toEqual([[], false]);
	const copy = Workbook.adopt(imported.document);
	const id = copy.sheets()[0]?.id ?? 1;
	expect(copy.displayText(id, 1, 1)).toBe("Tea, “green”");
	expect(copy.content(id, 2, 2)).toBe("=A2*2");
	expect(copy.style(id, 1, 1).font.b).toBe(true);
	expect(copy.color(copy.style(id, 1, 1).fill.color)?.toLowerCase()).toBe("#ffcc00");
	expect(copy.merges(id)).toEqual([area]);
	expect(copy.extent(id)).toEqual({ rows: 2, cols: 2 });
	expect(Math.abs(copy.size(id, "col", 1) - 200)).toBeLessThan(3);
});

it("reports a damaged file and keeps working", () => {
	expect(() => importXlsx(new Uint8Array([1, 2, 3]))).toThrow();
	expect(() => exportXlsx(new Uint8Array([1, 2, 3]))).toThrow();
	expect(exportXlsx(Workbook.create("x").snapshot().bytes).length).toBeGreaterThan(500);
});

const cells = '<sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>';
const comments = `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Ada</author></authors><commentList><comment ref="A1" authorId="0"><text><t>Hm</t><t/></text></comment></commentList></comments>`;

it.each([
	["/xl/comments/comment1.xml", "xl/comments/comment1.xml"],
	["../comments1.xml", "xl/comments1.xml"],
])("reads files with comments, at %s", (target, path) => {
	const link: [string, string] = ["hyperlink", "https://example.com/comments"];
	const relationships = { rId1: ["comments", target] as [string, string], rId2: link };
	const xml = `${cells}<hyperlinks><hyperlink ref="A1" r:id="rId2"/></hyperlinks>`;
	const file = makeXlsx([{ name: "One", xml, relationships }], { [path]: comments });
	const { document, dropped, revealed } = importXlsx(file);
	expect([dropped, revealed]).toEqual([["comments"], false]);
	const book = Workbook.adopt(document);
	expect(book.sheets()).toEqual([{ id: 1, name: "One" }]);
	expect(book.displayText(1, 1, 1)).toBe("7");
});

it("says what it cannot bring along", () => {
	const rules =
		'<sheetProtection sheet="1"/><autoFilter ref="A1:A2"/><dataValidations count="1"><dataValidation type="list" sqref="A1"><formula1>"a,b"</formula1></dataValidation></dataValidations>';
	const file = makeXlsx(
		[
			{ name: "One", xml: cells },
			{ name: "Two", xml: cells + rules },
		],
		{
			"xl/charts/chart1.xml": "<c/>",
			"xl/media/image1.png": "",
		},
	);
	expect(importXlsx(file).dropped).toEqual([
		"charts",
		"images",
		"dropdowns and other input rules",
		"filters",
		"sheet protection",
	]);
	const talk =
		'<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>autoFilter dataBar</t></is></c></row></sheetData>';
	expect(importXlsx(makeXlsx([{ name: "One", xml: talk }])).dropped).toEqual([]);
});

it("shows what was hidden, because nobody could bring it back", () => {
	const xml =
		'<cols><col min="2" max="2" width="12" customWidth="1" hidden="1"/><col min="3" max="3" width="0" customWidth="1" hidden="1"/></cols><sheetData><row r="1" hidden="1" ht="30" customHeight="1"><c r="A1"><v>7</v></c></row><row r="2" hidden="1" ht="0"/></sheetData>';
	const file = makeXlsx([
		{ name: "One", xml },
		{ name: "Two", xml: cells, state: "veryHidden" },
	]);
	const { document, dropped, revealed } = importXlsx(file);
	expect([dropped, revealed]).toEqual([[], true]);
	const book = Workbook.adopt(document);
	const usual = Workbook.create("x");
	expect(book.sheets().map(({ name }) => name)).toEqual(["One", "Two"]);
	expect([book.size(1, "col", 2), book.size(1, "row", 1)]).toEqual([108, 46.875]);
	expect(book.size(1, "col", 3)).toBe(usual.size(1, "col", 3));
	expect(book.size(1, "row", 2)).toBeGreaterThan(15);
	// Back in Excel nothing is hidden either.
	expect(importXlsx(exportXlsx(document)).revealed).toBe(false);
});
