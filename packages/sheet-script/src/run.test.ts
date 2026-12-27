import { beforeAll, describe, expect, it } from "bun:test";
import { type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../sheet-core/src/testing";
import type { Spreadsheet } from "./api";
import { run } from "./run";

beforeAll(initTestEngine);

const input = (...cells: [number, number, string][]): Op => ({ t: "input", sheet: 1, cells });
const table = [
	input([1, 1, "Fruit"], [1, 2, "Kg"], [2, 1, "Fig"], [2, 2, "3"], [3, 1, "Plum"], [3, 2, "4.5"]),
	input([4, 2, "=SUM(B2:B3)"]),
];

/** Runs a script on a sheet with these contents, and makes its edit there. */
async function script(ops: Op[], main: (book: Spreadsheet) => unknown) {
	const book = Workbook.create("t", { evaluate: false });
	const snapshot = { ...book.snapshot(), revision: 0 };
	const outcome = await run(main, { snapshot, commits: [{ revision: 1, id: "a", ops }] });
	const after = Workbook.load(snapshot);
	after.apply(ops);
	after.apply(outcome.ops);
	const text = (row: number, col: number) => after.displayText(1, row, col);
	return { ...outcome, after, text };
}

describe("reading", () => {
	it("gives values as they are, and results of formulas", async () => {
		const cells = input(
			[1, 1, "2"],
			[1, 2, "=A1/3"],
			[1, 3, "TRUE"],
			[1, 4, "'007"],
			[2, 1, "=1/0"],
		);
		const { result } = await script([cells], (book) => book.range("A1:D2").values);
		expect(result).toEqual([
			[2, 0.66666666666667, true, "007"],
			["#DIV/0!", null, null, null],
		]);
	});

	it("gives dates whose UTC parts are what the cell shows", async () => {
		const cells = input([1, 1, "2026-12-23"], [2, 1, "2026-12-23 18:30"]);
		const { result } = await script([cells], (book) =>
			book.range("A1:A2").values.map(([at]) => at instanceof Date && at.toISOString()),
		);
		expect(result).toEqual(["2026-12-23T00:00:00.000Z", "2026-12-23T18:30:00.000Z"]);
	});

	it("reads whole columns as far as they are used, and other sheets", async () => {
		const other: Op = { t: "input", sheet: 2, cells: [[1, 1, "there"]] };
		const { result } = await script([...table, { t: "addSheet" }, other], (book) => [
			book.range("A:A").values.flat(),
			book.sheet("Sheet1").used().address,
			book.range("Sheet2!A1").value,
			book.sheets.map((sheet) => sheet.name),
		]);
		expect(result).toEqual([
			["Fruit", "Fig", "Plum", null],
			"A1:B4",
			"there",
			["Sheet1", "Sheet2"],
		]);
	});
});

describe("writing", () => {
	it("hands back a single edit, with everything it wrote", async () => {
		const { ops, text, result } = await script(table, (book) => {
			const sheet = book.sheet();
			sheet.range("C1").value = "Price";
			sheet.range("C2:C3").values = sheet.range("B2:B3").values.map(([kg]) => [Number(kg) * 2]);
			return "done";
		});
		const [op] = ops;
		expect(ops).toHaveLength(1);
		expect(op?.t === "input" && op.cells.map(([row, col]) => [row, col])).toEqual([
			[1, 3],
			[2, 3],
			[3, 3],
		]);
		expect([text(1, 3), text(2, 3), text(3, 3)]).toEqual(["Price", "6", "9"]);
		expect(result).toBe("done");
	});

	it("shows what formulas make of what it wrote", async () => {
		const { result } = await script(table, (book) => {
			book.range("B2").value = 10;
			const total = book.range("B4").value;
			book.range("D1").formula = "=B4*2";
			return [total, book.range("D1").value];
		});
		expect(result).toEqual([14.5, 29]);
	});

	it("keeps texts as texts, and types what is written as a formula", async () => {
		const { after } = await script([], (book) => {
			book.range("A1:A5").values = [["007"], ["=A1"], ["1/2/2026"], ["'quoted"], ["plain"]];
			book.range("B1:B3").formulas = [["007"], ["=B1+1"], ["1/2/2026"]];
			book.range("C1:C3").values = [[new Date(Date.UTC(2026, 11, 23))], [null], [true]];
		});
		const shown = (col: number, rows: number) =>
			Array.from({ length: rows }, (_, row) => after.displayText(1, row + 1, col));
		expect(shown(1, 5)).toEqual(["007", "=A1", "1/2/2026", "'quoted", "plain"]);
		expect(shown(2, 3)).toEqual(["7", "8", "1/2/2026"]);
		expect(shown(3, 3)).toEqual(["2026-12-23", "", "TRUE"]);
		expect(after.values(1, { row: 1, col: 1, rows: 5, cols: 1 }).flat()).toSatisfy((values) =>
			values.every(({ kind }) => kind === "text"),
		);
	});

	it("adds rows below the last, inserts and deletes some, and formats", async () => {
		const { text, after } = await script(table, (book) => {
			const sheet = book.sheet();
			sheet.append([["Pear", 1]]);
			sheet.insertRows(2);
			sheet.range("A2:B2").values = [["Apple", 2]];
			sheet.deleteRows(3);
			sheet.range("A1:B1").format({ bold: true, fill: "#ffee00" });
		});
		expect([1, 2, 3, 4, 5].map((row) => text(row, 1))).toEqual([
			"Fruit",
			"Apple",
			"Plum",
			"",
			"Pear",
		]);
		expect(after.style(1, 1, 1).font.b).toBe(true);
		expect(after.style(1, 1, 2).fill.color).toBe("#ffee00");
	});

	it("makes one operation of many small writes, with reads in between", async () => {
		const numbers = input(
			...Array.from({ length: 500 }, (_, i) => [i + 1, 1, "1"] as [number, number, string]),
		);
		const { ops, text } = await script([numbers], (book) => {
			for (let row = 1; row <= 500; row++) {
				const above = row > 1 ? Number(book.range(`B${row - 1}`).value) : 0;
				book.range(`B${row}`).value = above + Number(book.range(`A${row}`).value);
			}
		});
		expect(ops).toHaveLength(1);
		expect(text(500, 2)).toBe("500");
	});

	it("fills a block with one value, and writes a table from its first cell", async () => {
		const { text } = await script([], (book) => {
			book.range("A1:B2").value = 5;
			book.range("D1").values = [
				[1, 2],
				[3, 4],
			];
		});
		expect([text(2, 2), text(2, 5)]).toEqual(["5", "4"]);
	});
});

describe("mistakes", () => {
	const failure = async (main: (book: Spreadsheet) => unknown) => {
		const { error, ops } = await script(table, main);
		return { error, ops };
	};

	it("leave the sheet alone, even halfway", async () => {
		const outcome = await failure((book) => {
			book.range("A1").value = "changed";
			throw new Error("Oh no");
		});
		expect(outcome).toEqual({ error: "Oh no", ops: [] });
	});

	it("say what is wrong", async () => {
		const says = async (main: (book: Spreadsheet) => unknown) => (await failure(main)).error;
		expect(await says((book) => book.range("nope"))).toContain('"nope"');
		expect(await says((book) => book.sheet("Nope"))).toContain('"Nope"');
		expect(
			await says((book) => {
				book.range("A1:B2").values = [[1, 2, 3]];
			}),
		).toContain("A1:B2");
		expect(
			await says((book) => {
				book.range("A1").value = Number.NaN;
			}),
		).toContain("A1");
	});
});

it("tells what it changed", async () => {
	const { changes } = await script(table, (book) => {
		book.range("B2").value = 10;
		book.range("C2").formula = "=B2";
	});
	expect(changes).toEqual({
		count: 2,
		cells: [
			{ cell: "Sheet1!B2", before: "3", after: "10" },
			{ cell: "Sheet1!C2", before: "", after: "=B2" },
		],
	});
});
