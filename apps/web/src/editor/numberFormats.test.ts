import { beforeAll, expect, it } from "bun:test";
import { getSupportedLocales, localeOf } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { changeDecimals, numberFormats } from "./numberFormats";

beforeAll(initTestEngine);

it.each([
	["general", 1, "0.0"],
	["general", -1, "0"],
	["#,##0.00", 1, "#,##0.000"],
	["#,##0.00", -1, "#,##0.0"],
	["#,##0.0", -1, "#,##0"],
	["#,##0", -1, "#,##0"],
	["0.00%", -1, "0.0%"],
	["$#,##0.00;-$#,##0.00", 1, "$#,##0.000;-$#,##0.000"],
	["yyyy-mm-dd", 1, "yyyy-mm-dd"],
] as const)("%s with %i decimals is %s", (format, step, expected) => {
	expect(changeDecimals(format, step)).toBe(expected);
});

it("offers formats with an example of each", () => {
	const offered = (locale: string) =>
		numberFormats(localeOf(locale)).map(({ label, example }) => `${label}: ${example}`);
	expect(offered("en")).toEqual([
		"Automatic: ",
		"Number: 1,234.50",
		"Whole number: 1,235",
		"Percent: 12.50%",
		"Currency ($): $1,234.50",
		"Currency (€): €1,234.50",
		"Date: 2026-01-31",
		"Date and time: 2026-01-31 14:05",
	]);
	expect(offered("de")).toEqual([
		"Automatic: ",
		"Number: 1.234,50",
		"Whole number: 1.235",
		"Percent: 12,50%",
		"Currency (€): 1.234,50 €",
		"Currency ($): 1.234,50 $",
		"Date: 31.01.2026",
		"Date and time: 31.01.2026 14:05",
		"Date (ISO): 2026-01-31",
	]);
	expect(offered("pt")).toContain("Currency (R$): R$ 1.234,50");
	expect(offered("en-IN")).toContain("Currency (₹): ₹1,234.50");
});

it("has examples in every locale", () => {
	for (const id of getSupportedLocales()) {
		for (const { label, example } of numberFormats(localeOf(id)).slice(1)) {
			expect(`${id} ${label}: ${example}`).toMatch(/\d/);
			expect(example).not.toContain("#");
		}
	}
});
