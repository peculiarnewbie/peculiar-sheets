import { beforeAll, describe, expect, it } from "bun:test";
import { localeOf } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { officeFormat, readShown, settleFormulas, usableFormats } from "./foreign";

beforeAll(initTestEngine);

describe("number formats from Office", () => {
	it("are read from CSS strings and names", () => {
		const formats = {
			General: undefined,
			"": undefined,
			'"0\\.00"': "0.00",
			'"\\#\\,\\#\\#0\\.00"': "#,##0.00",
			'"\\0022$\\0022\\#\\,\\#\\#0\\.00"': '"$"#,##0.00',
			'"0\\0022 cm\\0022"': '0" cm"',
			'"m\\/d\\/yyyy"': "m/d/yyyy",
			'"\\@"': "@",
			Percent: "0.00%",
			'"Short Date"': "m/d/yyyy",
			'"Medium Time"': "h:mm AM/PM",
			Standard: "#,##0.00",
		};
		for (const [css, format] of Object.entries(formats)) {
			expect([css, officeFormat(css)]).toEqual([css, format]);
		}
	});
});

describe("what a cell shows", () => {
	it("gives back the number behind it", () => {
		const cells = [
			["1,234.50", "#,##0.00", "1234.5"],
			["$1,234.50", '"$"#,##0.00', "1234.5"],
			[" $ (12.00)", "_($* #,##0.00_);_($* (#,##0.00)", "-12"],
			["-3.5 €", "0.0 €", "-3.5"],
			["12.5%", "0.0%", "0.125"],
			["1.20E+03", "0.00E+00", "1200"],
			["31-Jan-26", "d-mmm-yy", "46053"],
			["1/31/2026", "m/d/yyyy", "46053"],
			["5/2/2026", "d/m/yyyy", "46058"],
			["05.02.26", "dd.mm.yy", "46058"],
			["9:30", "h:mm", String(9.5 / 24)],
		] as const;
		for (const [shown, format, typed] of cells) {
			expect([shown, readShown(shown, format, localeOf("en"))]).toEqual([shown, typed]);
		}
	});
	it("is read the way the document's locale writes it", () => {
		const cells = [
			["1.234,50", "#,##0.00", "1234.5"],
			["1.234,50 €", '#,##0.00 "€"', "1234.50"],
			["-12,5%", "0.0%", "-0.125"],
			["31.01.2026", "m/d/yyyy", "46053"],
			["31.01.26", "dd.mm.yy", "46053"],
			["1,20E+03", "0.00E+00", "1200"],
			["Milch", "0.00", "Milch"],
		] as const;
		for (const [shown, format, typed] of cells) {
			expect([shown, readShown(shown, format, localeOf("de"))]).toEqual([shown, typed]);
		}
	});
	it("stays text where it is text", () => {
		const read = (text: string, format: string) => readShown(text, format, localeOf("en"));
		expect(read("007", "@")).toBe("'007");
		expect(read("milk", "@")).toBe("milk");
		expect(read("milk", "0.00")).toBe("milk");
		expect(read("31/01/2026", "m/d/yyyy")).toBe("31/01/2026");
		// A decimal comma, which would be read as thousands.
		expect(read("1.234,50", "#,##0.00")).toBe("1.234,50");
	});
});

describe("formulas from other apps", () => {
	it("are kept if they give the same result here, and replaced by it if not", () => {
		const contents = [
			["2", "=A1*3", "=SUM(A1:B1)", "=NOSUCH(A1)"],
			["a", '=A2&"b"', "=A1/3", "=A1=2"],
			["7", "=RAND()", "=A3+1", "x"],
		];
		const expected = [
			["", "6", "8", "42"],
			["", "ab", "0.666666666666667", "TRUE"],
			["", "0.5", "9", ""],
		];
		expect(settleFormulas(contents, expected)).toEqual([
			["2", "=A1*3", "=SUM(A1:B1)", "42"],
			["a", '=A2&"b"', "=A1/3", "=A1=2"],
			["7", "0.5", "9", "x"],
		]);
	});
});

describe("formats the engine can't show", () => {
	it("are found out", () => {
		expect([...usableFormats(["0.00", "bogus{{", "yyyy-mm-dd", "@"])]).toEqual([
			"0.00",
			"yyyy-mm-dd",
			"@",
		]);
	});
});
