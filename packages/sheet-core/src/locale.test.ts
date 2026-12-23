import { beforeAll, describe, expect, it } from "bun:test";
import { canonicalFormula, localeOf, localizeFormula, readLocal, showLocal } from "./index";
import { initTestEngine } from "./testing";

beforeAll(initTestEngine);

describe("formulas", () => {
	it.each([
		["=SUM(A1,1.5)", "=SUM(A1;1,5)"],
		["=IF(A1>.5,\"1.5, or more\",'My, sheet'!B2)", "=IF(A1>,5;\"1.5, or more\";'My, sheet'!B2)"],
		["={1,2.5;3,4}", "={1\\2,5;3\\4}"],
		["=1.5e-3+Sheet1.2!A1", "=1,5e-3+Sheet1.2!A1"],
		["=SUM(A1:B2,C3)*10", "=SUM(A1:B2;C3)*10"],
		["=price.net*2", "=price.net*2"],
	])("%s is written %s with a decimal comma", (canonical, local) => {
		const german = localeOf("de");
		expect(localizeFormula(canonical, german)).toBe(local);
		expect(canonicalFormula(local, german)).toBe(canonical);
	});

	it("may also separate arguments with commas", () => {
		const german = localeOf("de");
		expect(canonicalFormula("=SUM(A1,B1)", german)).toBe("=SUM(A1,B1)");
		expect(canonicalFormula("=SUM(A1,5)", german)).toBe("=SUM(A1,5)");
		expect(canonicalFormula("=ROUND(1,5;0)", german)).toBe("=ROUND(1.5,0)");
	});

	it("stay as they are where the decimal is a point", () => {
		expect(localizeFormula("=SUM(A1,1.5)", localeOf("en-GB"))).toBe("=SUM(A1,1.5)");
		expect(canonicalFormula("=SUM(A1,1.5)", localeOf("ja"))).toBe("=SUM(A1,1.5)");
	});
});

describe("typed text", () => {
	const read = (locale: string, typed: string) => readLocal(typed, localeOf(locale));

	it.each([
		["de", "1,5", "1.5"],
		["de", "1.234,5", "1,234.5"],
		["de", "-1.234", "-1,234"],
		["de", "12,5 %", "12.5%"],
		["de", "2,5e3", "2.5e3"],
		["en-IN", "12,34,567.5", "1,234,567.5"],
		["fr", "1 234,5", "1,234.5"],
		["de-CH", "1'234.5", "1,234.5"],
		["en-GB", "1,234.5", "1,234.5"],
		["pl", "12:30", "12:30"],
		["de", "TRUE", "TRUE"],
		["de", "Hallo", "Hallo"],
		["de", "+A1*1,5", "+A1*1.5"],
	])("%s: %s is %s", (locale, typed, text) => {
		expect(read(locale, typed)).toEqual({ text });
	});

	it.each([
		// 31 January 2026 is day 46053.
		["en-GB", "31/1/2026", "46053", "dd/m/yyyy"],
		["de", "31.01.2026", "46053", "dd.mm.yyyy"],
		["de", "31.1.26", "46053", "dd.m.yy"],
		["sv", "2026-01-31", "46053", "yyyy-mm-dd"],
		["de", "2026-01-31", "46053", "yyyy-mm-dd"],
		["ja", "2026年1月31日", "46053", 'yyyy"年"m"月"d"日"'],
		["de", "31. Januar 2026", "46053", "d. mmmm yyyy"],
		["es", "31 de enero de 2026", "46053", 'd" de "mmmm" de "yyyy'],
		["en-GB", "31/1/2026 12:00", "46053.5", "dd/m/yyyy h:mm"],
	])("%s: %s is a date", (locale, typed, text, format) => {
		expect(read(locale, typed)).toEqual({ text, format });
	});

	it.each([
		["de", "1.234,50 €", "1234.50", "#,##0.00 €"],
		["en-GB", "£1,200", "1200", "[$£]#,##0"],
		["en-GB", "-£1.50", "-1.50", "[$£]#,##0.00"],
		["pl", "15 zł", "15", "#,##0 [$zł]"],
	])("%s: %s is money", (locale, typed, text, format) => {
		expect(read(locale, typed)).toEqual({ text, format });
	});

	it.each([
		["en-GB", "1/31/2026"],
		["de", "1.5.6"],
		["de", "31/31/2026"],
		["en-GB", "31/2/2026"],
	])("%s: %s is just text", (locale, typed) => {
		const { text, format } = read(locale, typed);
		expect([text.replace(/^'/, ""), format]).toEqual([typed, undefined]);
	});

	it("keeps what only reads as a number in the United States as text", () => {
		expect(read("de", "1.5")).toEqual({ text: "'1.5" });
		expect(read("fr", "1,234.5")).toEqual({ text: "'1,234.5" });
	});
});

describe("text to edit", () => {
	it.each([
		["de", "1.5", false, "1,5"],
		["de", "12.5%", false, "12,5%"],
		["de", "=SUM(A1,1.5)", false, "=SUM(A1;1,5)"],
		["de", "1.5", true, "1.5"],
		["de", "1,5", true, "'1,5"],
		["en-GB", "31/1/2026", true, "'31/1/2026"],
		["de", "Hallo", true, "Hallo"],
		["en", "1.5", false, "1.5"],
	])("%s: %s is shown as %s", (locale, text, isText, shown) => {
		expect(showLocal(text, isText, localeOf(locale))).toBe(shown);
	});
});
