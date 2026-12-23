import { beforeAll, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Op, type Rule, Workbook } from "@peculiarnewbie/sheet-core";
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
	expect([imported.dropped, imported.unseen, imported.revealed]).toEqual([[], [], []]);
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
	expect([dropped, revealed]).toEqual([["comments"], []]);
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
	const bars =
		'<conditionalFormatting sqref="A1"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>';
	const shown = importXlsx(makeXlsx([{ name: "One", xml: cells + bars }]));
	expect([shown.dropped, shown.unseen]).toEqual([[], ["data bars"]]);
	const talk =
		'<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>autoFilter dataBar</t></is></c></row></sheetData>';
	expect(importXlsx(makeXlsx([{ name: "One", xml: talk }])).dropped).toEqual([]);
});

const hiding =
	'<cols><col min="2" max="2" width="12" customWidth="1" hidden="1"/><col min="3" max="3" width="0" customWidth="1" hidden="1"/></cols><sheetData><row r="1" hidden="1" ht="30" customHeight="1"><c r="A1"><v>7</v></c></row><row r="2" hidden="1" ht="0"/></sheetData>';

it("keeps rows and columns hidden, there and back", () => {
	const { document, dropped, revealed } = importXlsx(makeXlsx([{ name: "One", xml: hiding }]));
	expect([dropped, revealed]).toEqual([[], []]);
	for (const bytes of [document, importXlsx(exportXlsx(document)).document]) {
		const book = Workbook.adopt(bytes);
		const hidden = (axis: "row" | "col") => [1, 2, 3, 4].filter((at) => book.isHidden(1, axis, at));
		expect([hidden("row"), hidden("col")]).toEqual([
			[1, 2],
			[2, 3],
		]);
		const show = { t: "hide", sheet: 1, from: 1, to: 3, hidden: false } as const;
		book.apply([
			{ ...show, axis: "row" },
			{ ...show, axis: "col" },
		]);
		const usual = Workbook.create("x");
		expect([book.size(1, "col", 2), book.size(1, "row", 1)]).toEqual([108, 46.875]);
		// These were hidden by giving them no size.
		expect(book.size(1, "col", 3)).toBe(usual.size(1, "col", 3));
		expect(book.size(1, "row", 2)).toBeGreaterThan(15);
	}
});

it("shows hidden sheets, and rows hidden by a filter it leaves out", () => {
	const filter =
		'<autoFilter ref="A1:A2"><filterColumn colId="0"><filters><filter val="7"/></filters></filterColumn></autoFilter>';
	const table = `<table>${filter}</table>`;
	const other = { name: "Two", xml: cells, state: "veryHidden" } as const;
	const inSheet = importXlsx(makeXlsx([{ name: "One", xml: hiding + filter }, other]));
	expect([inSheet.dropped, inSheet.revealed]).toEqual([["filters"], ["sheets", "rows"]]);
	const book = Workbook.adopt(inSheet.document);
	expect(book.sheets().map(({ name }) => name)).toEqual(["One", "Two"]);
	expect([book.isHidden(1, "row", 1), book.isHidden(1, "col", 2)]).toEqual([false, true]);
	const inTable = makeXlsx([{ name: "One", xml: hiding }], { "xl/tables/table1.xml": table });
	expect(importXlsx(inTable).revealed).toEqual(["rows"]);
});

it("takes names, links and conditional formatting to Excel and back", () => {
	const book = Workbook.create("Book");
	const format = { fill: { color: "#ffcc00" }, font: { b: true } };
	const rest = { format, stop_if_true: false };
	const rule = (id: string, held: Rule["rule"]): Op => ({
		t: "rule",
		sheet: 1,
		rule: { id, areas: [{ row: 1, col: 1, rows: 3, cols: 1 }], rule: held },
	});
	book.apply([
		{
			t: "input",
			sheet: 1,
			cells: [
				[1, 1, "5"],
				[2, 1, "Done"],
				[3, 1, "50"],
				[1, 2, "=SUM(prices)"],
				[2, 2, "site"],
				[3, 2, "there"],
			],
		},
		{ t: "name", name: "prices", formula: "Sheet1!$A$1:$A$3" },
		{
			t: "link",
			sheet: 1,
			cells: [
				[2, 2, { type: "External", target: "https://example.com/?a=1&b=2" }],
				[3, 2, { type: "Internal", location: "Sheet1!A3" }],
			],
		},
		rule("a", { type: "Formula", formula: "=$A1>10", ...rest }),
		rule("b", { type: "CellIs", operator: "Equal", formula: '="Done"', formula2: null, ...rest }),
		rule("c", {
			type: "ColorScale",
			thresholds: [
				{ cfvo: "Min", color: "#ffffff" },
				{ cfvo: { Percentile: 50 }, color: "#ffd666" },
				{ cfvo: "Max", color: "#57bb8a" },
			],
		}),
	]);
	const { document, dropped, unseen, revealed } = importXlsx(exportXlsx(book.snapshot().bytes));
	expect([dropped, unseen, revealed]).toEqual([[], [], []]);
	const copy = Workbook.adopt(document);
	expect(copy.names()).toEqual(book.names());
	expect(copy.displayText(1, 1, 2)).toBe("55");
	expect(copy.link(1, 2, 2)).toEqual({
		type: "External",
		target: "https://example.com/?a=1&b=2",
	});
	expect(copy.link(1, 3, 2)).toEqual({ type: "Internal", location: "Sheet1!A3" });
	const looks = (from: Workbook) =>
		[1, 2, 3].map((row) => {
			const { fill, font } = from.shownStyle(1, row, 1);
			return [from.color(fill.color)?.toLowerCase(), font.b === true];
		});
	expect(looks(copy)).toEqual(looks(book));
	expect(looks(book)).toEqual([
		["#ffffff", false],
		["#ffcc00", true],
		["#ffcc00", true],
	]);
	expect(copy.extras(1).rules.map(({ rule: { type } }) => type)).toEqual([
		"Formula",
		"CellIs",
		"ColorScale",
	]);
});
