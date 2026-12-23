import { beforeAll, describe, expect, it } from "bun:test";
import { type Chart, columnNumber, parseArea, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { readChart } from "./chartData";
import { drawChart, niceTicks, shorten, spread, tickText } from "./chartDrawing";

beforeAll(() => initTestEngine());

const measure = (text: string) => text.length * 6;

/** A sheet with these rows in its top left corner. */
function sheetOf(rows: string[][]) {
	const book = Workbook.create("Book");
	book.apply([
		{
			t: "input",
			sheet: 1,
			cells: rows.flatMap((row, r) =>
				row.map((text, c): [number, number, string] => [r + 1, c + 1, text]),
			),
		},
	]);
	return book;
}
const chart = (range: string, change: Partial<Chart> = {}): Chart => {
	const area = parseArea(range);
	if (!area) throw new Error(`Not a range: ${range}`);
	return {
		id: "chart",
		kind: "column",
		title: "",
		stacked: false,
		area,
		header: true,
		labels: true,
		cell: { row: 1, col: columnNumber("F") },
		dx: 0,
		dy: 0,
		width: 500,
		height: 300,
		...change,
	};
};
const SALES = [
	["Month", "North", "Notes", "South"],
	["Jan", "$1,200.00", "cold", "800"],
	["Feb", "$900.00", "", ""],
	["Mar", "=B2*2", "warm", "-300"],
];

describe("reading", () => {
	it("makes a series of every column with numbers, under its heading", () => {
		const data = readChart(sheetOf(SALES), 1, chart("A1:D9"), new Set());
		expect(data.labels).toEqual(["Jan", "Feb", "Mar"]);
		expect(data.series.map(({ name, values }) => [name, values])).toEqual([
			["North", [1200, 900, 2400]],
			["South", [800, undefined, -300]],
		]);
		expect(data.sample).toBe("$1,200.00");
	});

	it("leaves out rows and columns that somebody hid", () => {
		const book = sheetOf(SALES);
		const hide = { t: "hide", sheet: 1, hidden: true } as const;
		book.apply([
			{ ...hide, axis: "row", from: 3, to: 3 },
			{ ...hide, axis: "col", from: 2, to: 2 },
		]);
		const data = readChart(book, 1, chart("A1:D4"), new Set());
		expect(data.rows).toEqual([2, 4]);
		expect(data.series.map(({ name }) => name)).toEqual(["South"]);
	});

	it("leaves out rows that the filter hides, and copes with nothing to show", () => {
		const book = sheetOf(SALES);
		const data = readChart(book, 1, chart("A1:D4"), new Set([3]));
		expect(data.rows).toEqual([2, 4]);
		expect(readChart(book, 1, chart("C1:C4"), new Set()).series).toEqual([]);
		expect(readChart(book, 1, chart("H50:J60"), new Set()).series).toEqual([]);
		const { area: _, ...gone } = chart("A1:B2");
		expect(readChart(book, 1, gone, new Set()).series).toEqual([]);
	});

	it("takes the first column as positions in a scatter chart", () => {
		const book = sheetOf([
			["x", "y"],
			["1", "10"],
			["", "20"],
			["4", "40"],
		]);
		const data = readChart(book, 1, chart("A1:B4", { kind: "scatter", labels: false }), new Set());
		expect(data.across).toEqual([1, undefined, 4]);
		expect(data.series.map(({ name }) => name)).toEqual(["y"]);
	});

	it("spaces the dots of a scatter chart evenly when its first column holds names", () => {
		const data = readChart(sheetOf(SALES), 1, chart("A1:B4", { kind: "scatter" }), new Set());
		expect(data.across).toEqual([1, 2, 3]);
		expect(data.labels).toEqual(["Jan", "Feb", "Mar"]);
	});

	it("says what it leaves out", () => {
		const wide = [Array.from({ length: 11 }, (_, index) => String(index + 1))];
		const book = sheetOf(wide);
		const data = readChart(book, 1, chart("A1:K1", { header: false, labels: false }), new Set());
		expect(data.series.length).toBe(8);
		expect(data.note).toBe("Shows only the first 8 columns.");
	});
});

describe("axes", () => {
	it("chooses round numbers that cover the values", () => {
		expect(niceTicks(0, 87, 5)).toEqual([0, 20, 40, 60, 80, 100]);
		expect(niceTicks(-0.3, 0.7, 5)).toEqual([-0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8]);
		expect(niceTicks(0, 0, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
		expect(niceTicks(1e12, 1e12 + 1, 2).length).toBeGreaterThan(1);
	});

	it("writes numbers like the cells do", () => {
		expect(tickText([0, 500], "$1,200.00")(-1500)).toBe("-$1,500");
		expect(tickText([0, 0.25], "12.5%")(0.25)).toBe("25%");
		expect(tickText([0, 50_000], "7")(150_000)).toBe("150K");
		expect(tickText([0, 0.05], "0.1")(0.15)).toBe("0.15");
		expect(tickText([0, 500], "1.200,00 €", "de")(-1500)).toBe("-1.500 €");
		expect(tickText([0, 0.5], "R$ 1,20", "pt")(1.5)).toBe("R$ 1,5");
		expect(tickText([0, 5], "7 kg")(10)).toBe("10 kg");
	});

	it("shortens names and moves labels apart", () => {
		expect(shorten("Peculiar Sheets", 60, measure)).toBe("Peculiar…");
		expect(shorten("Peculiar", 60, measure)).toBe("Peculiar");
		expect(spread([50, 10, 52, 95], 15, 14, 96)).toEqual([50, 14, 65, 95]);
	});
});

describe("drawing", () => {
	const kinds = ["column", "bar", "line", "area", "pie", "scatter"] as const;
	const cases = {
		sales: SALES,
		"one value": [
			["a", "b"],
			["x", "5"],
		],
		zeros: [
			["a", "b"],
			["1", "0"],
			["2", "0"],
		],
		negative: [
			["a", "b", "c"],
			["1", "-4", "-1"],
			["2", "-9", "-2"],
		],
		tiny: [
			["a", "b"],
			["1", "1e-9"],
			["2", "3e-9"],
		],
	};
	for (const [name, rows] of Object.entries(cases)) {
		it(`keeps every kind of chart inside its frame: ${name}`, () => {
			const book = sheetOf(rows);
			for (const kind of kinds) {
				for (const stacked of [false, true]) {
					for (const [width, height] of [
						[500, 280],
						[150, 90],
					] as const) {
						const options = chart("A1:D4", { kind, stacked });
						const data = readChart(book, 1, options, new Set());
						const drawing = drawChart(options, data, width, height, measure);
						const { grid, shapes, labels } = drawing;
						const text = JSON.stringify([grid, shapes, labels]);
						expect(text).not.toContain("NaN");
						expect(text).not.toContain("null"); // which NaN and Infinity turn into
						for (const label of labels) {
							const size = measure(label.text);
							const left = label.x - { start: 0, middle: size / 2, end: size }[label.anchor];
							expect(left, `${kind} ${label.text}`).toBeGreaterThanOrEqual(-1);
							expect(left + size, `${kind} ${label.text}`).toBeLessThanOrEqual(width + 1);
							expect(label.y).toBeGreaterThan(0);
							expect(label.y).toBeLessThanOrEqual(height);
						}
						for (let x = 5; x < width; x += 40) drawing.find(x, height / 2);
					}
				}
			}
		});
	}

	it("tells which values are under the pointer", () => {
		const book = sheetOf(SALES);
		const data = readChart(book, 1, chart("A1:D4"), new Set());
		const drawing = drawChart({ kind: "column", stacked: false }, data, 500, 300, measure);
		const found = drawing.find(480, 150);
		expect(found?.heading).toBe("Mar");
		expect(found?.values.map(({ name }) => name)).toEqual(["North", "South"]);
		expect(drawing.legend.map(({ name }) => name)).toEqual(["North", "South"]);
		expect(drawing.find(2, 150)).toBeUndefined();
	});

	it("puts small slices of a pie together", () => {
		const rows = Array.from({ length: 9 }, (_, index) => [`p${index}`, String(10 + index)]);
		const options = chart("A1:B9", { kind: "pie", header: false });
		const data = readChart(sheetOf(rows), 1, options, new Set());
		const { labels, shapes } = drawChart(options, data, 500, 300, measure);
		expect(shapes.length).toBe(6);
		expect(labels.map(({ text }) => text)).toContain("4 others 36.5%");
	});

	it("names lines at their end when there is room, and in a legend otherwise", () => {
		const draw = (last: string) => {
			const rows = [
				["", "one", "two"],
				["a", "1", "1"],
				["b", "9", last],
			];
			const data = readChart(sheetOf(rows), 1, chart("A1:C3"), new Set());
			return drawChart({ kind: "line", stacked: false }, data, 500, 300, measure);
		};
		expect(draw("2").legend).toEqual([]);
		expect(draw("2").labels.map(({ text }) => text)).toContain("two");
		expect(draw("9").legend.length).toBe(2);
	});
});
