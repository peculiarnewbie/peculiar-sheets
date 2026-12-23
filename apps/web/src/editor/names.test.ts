import { beforeAll, expect, it } from "bun:test";
import { Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { findName, fixedReference, namedPlace, readPlace, shortName } from "./names";

beforeAll(initTestEngine);

const SHEETS = [
	{ id: 1, name: "Main" },
	{ id: 4, name: "It's 2026" },
];
const area = (row: number, col: number, rows: number, cols: number) => ({ row, col, rows, cols });

it("reads one reference and nothing else", () => {
	expect(readPlace("b2", 1, SHEETS)).toEqual({ sheet: 1, area: area(2, 2, 1, 1) });
	expect(readPlace("main!$A$1:B3", 4, SHEETS)).toEqual({ sheet: 1, area: area(1, 1, 3, 2) });
	expect(readPlace("'It''s 2026'!C1", 1, SHEETS)).toEqual({ sheet: 4, area: area(1, 3, 1, 1) });
	for (const text of ["", "price", "A1+B1", "Gone!A1", "SUM(A1)", "1"]) {
		expect([text, readPlace(text, 1, SHEETS)]).toEqual([text, undefined]);
	}
});

it("writes places so that they mean the same everywhere", () => {
	const whole = readPlace("B:C", 1, SHEETS)?.area ?? area(1, 1, 1, 1);
	const cases = [
		[area(2, 2, 1, 1), "B2", "Main!$B$2"],
		[area(1, 27, 3, 2), "AA1:AB3", "Main!$AA$1:$AB$3"],
		[whole, "B:C", "Main!$B:$C"],
	] as const;
	for (const [place, short, fixed] of cases) {
		expect([shortName(place), fixedReference("Main", place)]).toEqual([short, fixed]);
		expect(readPlace(fixed, undefined, SHEETS)).toEqual({ sheet: 1, area: place });
	}
	expect(fixedReference("It's 2026", area(1, 1, 1, 1))).toBe("'It''s 2026'!$A$1");
});

it("finds a sheet's own names first", () => {
	const names = [
		{ name: "Price", formula: "Main!$A$1" },
		{ name: "price", scope: 4, formula: "Main!$A$2" },
		{ name: "rate", formula: "0.19" },
		{ name: "local", scope: 4, formula: "Main!$A$3" },
	];
	expect(findName(names, "PRICE", 1)).toBe(names[0] as never);
	expect(findName(names, "PRICE", 4)).toBe(names[1] as never);
	expect(findName(names, "local", 1)).toBeUndefined();
	const [price, , rate] = names;
	expect(price && namedPlace(price, SHEETS)).toEqual({ sheet: 1, area: area(1, 1, 1, 1) });
	expect(rate && namedPlace(rate, SHEETS)).toBeUndefined();
});

it("makes names that formulas can use", () => {
	const book = Workbook.create("t");
	const formula = fixedReference("Sheet1", area(1, 1, 3, 1));
	book.apply([
		{
			t: "input",
			sheet: 1,
			cells: [
				[1, 1, "1"],
				[3, 1, "5"],
				[1, 2, "=SUM(price)"],
			],
		},
		{ t: "name", name: "price", formula },
	]);
	expect(book.displayText(1, 1, 2)).toBe("6");
});
