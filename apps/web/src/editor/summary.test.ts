import { beforeAll, expect, it } from "bun:test";
import { localeOf, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { formatNumber, Summary } from "./summary";

beforeAll(initTestEngine);

it("adds up numbers, and counts everything that is not blank", () => {
	const book = Workbook.create("t");
	const typed = ["0.1", "=A1*2", "$1,200", "tea", "", "2026-01-31", "=1/0", "-5"];
	const cells = typed.map((text, i): [number, number, string] => [i + 1, 1, text]);
	book.apply([{ t: "input", sheet: 1, cells }]);
	const summary = new Summary();
	summary.add(book.values(1, { row: 1, col: 1, rows: 4, cols: 1 }));
	summary.add(book.values(1, { row: 5, col: 1, rows: 4, cols: 1 }));
	expect(summary).toMatchObject({ count: 7, numbers: 4, min: -5, max: 1200 });
	expect(formatNumber(summary.sum, localeOf("en"))).toBe("1,195.3");
	expect(formatNumber(summary.average, localeOf("en"))).toBe("298.825");
});

it.each([
	[0.1 + 0.2, "0.3"],
	[0, "0"],
	[-1234567.891, "-1,234,567.891"],
	[1 / 3, "0.333333"],
	[0.00001234, "0.00001234"],
	[1e21, "1e+21"],
])("writes %d as %s", (value, text) => {
	expect(formatNumber(value, localeOf("en"))).toBe(text);
});

it("writes numbers as the document does", () => {
	expect(formatNumber(1234567.891, localeOf("de"))).toBe("1.234.567,891");
	expect(formatNumber(1.5e-7, localeOf("de"))).toBe("1,5e-7");
});
