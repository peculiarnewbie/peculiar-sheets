import { beforeAll, describe, expect, it } from "bun:test";
import { copyLine, fillLine } from "./fill";
import type { CellInput } from "./ops";
import { initTestEngine } from "./testing";
import { Workbook } from "./workbook";

beforeAll(initTestEngine);

const down = (source: string[], count = 3) => fillLine(source, count, 1, "row");
const up = (source: string[], count = 3) => fillLine(source, count, -1, "row");

/** Types cells into a column, fills on from there, and returns what those cells show. */
function shown(typed: string[], count = 3, step: 1 | -1 = 1): string[] {
	const book = Workbook.create("t", { timeZone: "UTC" });
	const top = step === 1 ? 1 : count + 1;
	const type = (row: number, texts: string[]) =>
		book.apply([
			{ t: "input", sheet: 1, cells: texts.map((text, i): CellInput => [row + i, 1, text]) },
		]);
	type(top, typed);
	const area = { row: top, col: 1, rows: typed.length, cols: 1 };
	const filled = fillLine(
		typed.map((_, index) => book.content(1, top + index, 1)),
		count,
		step,
		"row",
	);
	const paint = book.capturePaint(1, area);
	const start = step === 1 ? top + typed.length : 1;
	const grid = filled.map((_, index) => {
		const length = typed.length;
		const position = start + index - top;
		return paint.grid[((position % length) + length) % length] ?? [];
	});
	book.apply([{ ...paint, row: start, grid }]);
	type(start, step === 1 ? filled : filled.toReversed());
	return Array.from({ length: count }, (_, index) => book.displayText(1, start + index, 1));
}

describe("continuing a series", () => {
	it("continues numbers with an equal step", () => {
		expect(down(["1", "3"])).toEqual(["5", "7", "9"]);
		expect(up(["1", "3"], 2)).toEqual(["-1", "-3"]);
		expect(down(["0.1", "0.2"], 2)).toEqual(["0.3", "0.4"]);
		expect(shown(["10%", "20%"])).toEqual(["30%", "40%", "50%"]);
		expect(shown(["$5", "$7.50"], 2)).toEqual(["$10", "$12.50"]);
	});

	it("goes on day by day from a date", () => {
		expect(shown(["1/30/2026"])).toEqual(["1/31/2026", "2/01/2026", "2/02/2026"]);
		expect(shown(["2026-02-27"])).toEqual(["2026-02-28", "2026-03-01", "2026-03-02"]);
		expect(shown(["Dec 31, 2026"], 2)).toEqual(["Jan 1, 2027", "Jan 2, 2027"]);
		expect(shown(["2026-03-01"], 2, -1)).toEqual(["2026-02-27", "2026-02-28"]);
		expect(shown(["2026-03-01 9:30"], 1)).toEqual(["2026-03-02 9:30"]);
	});

	it("keeps the distance between several dates", () => {
		expect(shown(["2026-01-05", "2026-01-12"])).toEqual(["2026-01-19", "2026-01-26", "2026-02-02"]);
		expect(shown(["2026-01-05", "2026-01-12"], 1, -1)).toEqual(["2025-12-29"]);
	});

	it("sees months and years between dates", () => {
		expect(shown(["2026-01-15", "2026-02-15"])).toEqual(["2026-03-15", "2026-04-15", "2026-05-15"]);
		expect(shown(["2025-01-01", "2026-01-01"], 2)).toEqual(["2027-01-01", "2028-01-01"]);
		expect(shown(["2026-01-31", "2026-02-28"])).toEqual(["2026-03-31", "2026-04-30", "2026-05-31"]);
		expect(shown(["2025-12-30", "2026-01-30"], 2)).toEqual(["2026-02-28", "2026-03-30"]);
		expect(shown(["2026-02-01", "2026-03-01"], 2, -1)).toEqual(["2025-12-01", "2026-01-01"]);
	});

	it("goes on hour by hour from a time", () => {
		expect(shown(["9:30"], 2)).toEqual(["10:30", "11:30"]);
		expect(shown(["9:00", "9:20"])).toEqual(["9:40", "10:00", "10:20"]);
		expect(shown(["1:00"], 2, -1)).toEqual(["23:00", "0:00"]);
		expect(shown(["25:00:00", "35:00:00"], 1)).toEqual(["45:00:00"]);
	});

	it("knows the days of the week and the months", () => {
		expect(down(["Monday"])).toEqual(["Tuesday", "Wednesday", "Thursday"]);
		expect(down(["Sat"], 2)).toEqual(["Sun", "Mon"]);
		expect(down(["Mon", "Wed"])).toEqual(["Fri", "Sun", "Tue"]);
		expect(down(["Nov"])).toEqual(["Dec", "Jan", "Feb"]);
		expect(down(["JAN", "APR"], 2)).toEqual(["JUL", "OCT"]);
		expect(down(["may"], 1)).toEqual(["jun"]);
		expect(down(["May", "June"], 1)).toEqual(["July"]);
		expect(up(["January"], 2)).toEqual(["December", "November"]);
		expect(down(["Nov 2026"])).toEqual(["Dec 2026", "Jan 2027", "Feb 2027"]);
		expect(down(["January 2026", "April 2026"], 1)).toEqual(["July 2026"]);
	});

	it("counts on where text ends in a number", () => {
		expect(down(["Item 1"])).toEqual(["Item 2", "Item 3", "Item 4"]);
		expect(down(["Item 1", "Item 3"], 2)).toEqual(["Item 5", "Item 7"]);
		expect(down(["INV-008"])).toEqual(["INV-009", "INV-010", "INV-011"]);
		expect(down(["'099"], 2)).toEqual(["'100", "'101"]);
		expect(up(["Item 2"], 4)).toEqual(["Item 1", "Item 0", "Item 1", "Item 2"]);
	});

	it("repeats everything else", () => {
		expect(down(["7"], 2)).toEqual(["7", "7"]);
		expect(down(["a", "b"])).toEqual(["a", "b", "a"]);
		expect(down(["1", "2", "4"])).toEqual(["1", "2", "4"]);
		expect(down(["Item 1", "Part 1"], 2)).toEqual(["Item 1", "Part 1"]);
		expect(down(["Mon", "1"], 2)).toEqual(["Mon", "1"]);
		expect(down(["TRUE"], 1)).toEqual(["TRUE"]);
		expect(down(["1E+20"], 1)).toEqual(["1E+20"]);
		expect(down(["ID 12345678901234567890"], 1)).toEqual(["ID 12345678901234567890"]);
		expect(down(["", ""], 2)).toEqual(["", ""]);
		expect(down(["=A1"], 2)).toEqual(["=A2", "=A3"]);
		expect(fillLine(["=A1"], 2, 1, "col")).toEqual(["=B1", "=C1"]);
	});
});

describe("copying a line", () => {
	it("repeats what would otherwise be a series, and moves formulas along", () => {
		expect(copyLine(["1/30/2026"], 2, 1, "row")).toEqual(["1/30/2026", "1/30/2026"]);
		expect(copyLine(["=A$1+B1"], 2, 1, "row")).toEqual(["=A$1+B2", "=A$1+B3"]);
		expect(copyLine(["Item 1", "=C2"], 2, -1, "col")).toEqual(["=A2", "Item 1"]);
	});
});
