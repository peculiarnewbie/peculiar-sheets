import { beforeAll, expect, it } from "bun:test";
import { Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { changeDecimals, NUMBER_FORMATS } from "./numberFormats";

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

it("offers only formats the engine renders as advertised", () => {
	const book = Workbook.create("Formats");
	const values: Record<string, string> = {
		"Whole number": "1234.6",
		Percent: "0.125",
		Date: "46053",
		"Date and time": String(46053 + (14 * 60 + 5.5) / 1440),
	};
	NUMBER_FORMATS.forEach(({ label, format, example }, index) => {
		if (!example) return;
		const row = index + 1;
		const area = { row, col: 1, rows: 1, cols: 1 };
		book.apply([
			{ t: "input", sheet: 1, cells: [[row, 1, values[label] ?? "1234.5"]] },
			{ t: "style", sheet: 1, area, path: "num_fmt", value: format },
		]);
		expect(`${label}: ${book.displayText(1, row, 1)}`).toBe(`${label}: ${example}`);
	});
});
