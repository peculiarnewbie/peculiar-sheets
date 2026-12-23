import type { Chart, Locale, SheetId, Workbook } from "@peculiarnewbie/sheet-core";
import { usedPart } from "./clipboard";
import { unseenRows, visibleParts } from "./filter";

/**
 * Told apart by most people with a colour vision deficiency, in this order. There
 * is no ninth colour, and dots, which mix freely, only stay apart in the first three.
 */
const COLORS = "#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17 #6a4ce2 #ec4647".split(" ");
const MAX_DOT_SERIES = 3;
const MAX_POINTS = 5_000;
const MAX_COLS = 50;
/** Reading this many formulas takes about a third of a second. */
const MAX_CELLS = 20_000;

export interface Series {
	name: string;
	color: string;
	/** The sheet's column. */
	col: number;
	values: (number | undefined)[];
}

export interface ChartData {
	/** The sheet's row for each point. */
	rows: number[];
	/** What each point is called. */
	labels: string[];
	/** Where each point is from left to right, in a scatter chart. */
	across: (number | undefined)[];
	acrossIsDate: boolean;
	series: Series[];
	/** How the first number is shown in its cell, for the axis to follow. */
	sample: string;
	/** How to write numbers and dates. */
	locale: Locale;
	/** What had to be left out. */
	note: string;
}

export function seriesColor(index: number): string {
	return COLORS[index] ?? "#8a90a0";
}

const EMPTY: Omit<ChartData, "locale"> = {
	rows: [],
	labels: [],
	across: [],
	acrossIsDate: false,
	series: [],
	sample: "",
	note: "",
};

/**
 * Read what a chart shows from its cells: a series per column that holds numbers. Rows and
 * columns that are out of sight are left out, whether a filter hides them or somebody did.
 */
export function readChart(
	book: Workbook,
	sheet: SheetId,
	chart: Pick<Chart, "kind" | "area" | "header" | "labels">,
	hidden: ReadonlySet<number>,
): ChartData {
	const { locale } = book;
	if (!chart.area) return { ...EMPTY, locale };
	const used = usedPart(book, sheet, chart.area);
	const area = { ...used, cols: Math.min(used.cols, MAX_COLS) };
	const maxPoints = Math.min(MAX_POINTS, Math.floor(MAX_CELLS / area.cols));
	const skip = chart.header ? 1 : 0;
	const isScatter = chart.kind === "scatter" && area.cols > 1;
	const firstSeries = isScatter || (chart.labels && area.cols > 1) ? 1 : 0;

	const body = { ...area, row: area.row + skip, rows: area.rows - skip };
	const parts = body.rows > 0 ? visibleParts(body, unseenRows(book, sheet, body, hidden)) : [];
	const rows: number[] = [];
	const grid = parts.flatMap((part) => {
		const count = Math.min(part.rows, maxPoints - rows.length);
		if (count === 0) return [];
		for (let index = 0; index < count; index++) rows.push(part.row + index);
		return book.values(sheet, { ...part, rows: count });
	});
	const isCut = parts.reduce((sum, part) => sum + part.rows, 0) > rows.length;
	while (grid.at(-1)?.every(({ kind }) => kind === "empty")) {
		grid.pop();
		rows.pop();
	}

	const all: Series[] = [];
	for (let index = firstSeries; index < area.cols; index++) {
		const col = area.col + index;
		if (book.isHidden(sheet, "col", col)) continue;
		const values = grid.map((row) => {
			const value = row[index];
			return value?.kind === "number" ? value.number : undefined;
		});
		if (values.every((value) => value === undefined)) continue;
		const heading = chart.header ? book.displayText(sheet, area.row, col).trim() : "";
		const name = heading || `Series ${all.length + 1}`;
		all.push({ name, color: seriesColor(all.length), col, values });
	}
	const series = all.slice(0, isScatter ? MAX_DOT_SERIES : COLORS.length);
	const [first] = series;
	const sampleAt = first?.values.findIndex((value) => value !== undefined) ?? -1;
	const notes = [
		...(series.length < all.length ? [`the first ${series.length} columns`] : []),
		...(isCut ? [`the first ${maxPoints.toLocaleString("en-US")} rows`] : []),
	];
	const starts = grid.map(([value]) => value);
	const hasPositions = isScatter && starts.some((value) => value && "number" in value);
	const note = notes.length > 0 ? `Shows only ${notes.join(" and ")}.` : "";
	return {
		rows,
		labels: rows.map((row, index) =>
			firstSeries === 1 ? book.displayText(sheet, row, area.col) : String(index + 1),
		),
		across: starts.map((value, index) => {
			if (!hasPositions) return index + 1; // Names have no place on a scale.
			return value && "number" in value ? value.number : undefined;
		}),
		acrossIsDate: hasPositions && starts.some((value) => value?.kind === "date"),
		series,
		sample: first ? book.displayText(sheet, rows[sampleAt] ?? 0, first.col) : "",
		locale,
		note,
	};
}
