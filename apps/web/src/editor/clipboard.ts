import {
	type Area,
	type CellInput,
	type CellValue,
	describeMoment,
	formatDelimited,
	type Op,
	offsetFormula,
	type PaintOp,
	parseDelimited,
	runsOf,
	type SheetId,
	type Workbook,
	wouldChange,
} from "@peculiarnewbie/sheet-core";
import { visibleParts, visibleRowsFrom } from "./filter";
import { contains } from "./geometry";

const MAX_COPY_CELLS = 500_000;

/** What was copied, with the formulas and formatting plain text cannot carry. */
export interface CopiedCells {
	text: string;
	sheet: SheetId;
	area: Area;
	/** The rows of `area` that were copied: those a filter does not hide. */
	rows: number[];
	contents: string[][];
	/** The same with results in place of formulas. */
	values: string[][];
	paint: PaintOp;
	cut: boolean;
}

function readRows<T>(
	rows: readonly number[],
	{ col, cols }: Area,
	read: (row: number, col: number) => T,
): T[][] {
	return rows.map((row) => Array.from({ length: cols }, (_, c) => read(row, col + c)));
}

/** Drop rows and columns past the last content, so copying a whole column stays cheap. */
export function usedPart(book: Workbook, sheet: SheetId, area: Area): Area {
	const used = book.used(sheet);
	return {
		...area,
		rows: Math.max(1, Math.min(area.rows, used.rows - area.row + 1)),
		cols: Math.max(1, Math.min(area.cols, used.cols - area.col + 1)),
	};
}

/** What to type to get a value. */
function valueText(value: CellValue | undefined): string {
	switch (value?.kind) {
		case "date":
			return describeMoment(value.number);
		case "number": {
			// Typing 1e-7 would also choose a format.
			const text = String(value.number);
			const digits = { useGrouping: false, maximumSignificantDigits: 15 };
			return text.includes("e") ? value.number.toLocaleString("en-US", digits) : text;
		}
		case "text":
			return wouldChange(value.text) ? `'${value.text}` : value.text;
		case "boolean":
		case "error":
			return value.text;
		default:
			return "";
	}
}

/** Reads what to type elsewhere to repeat the cells of a block, or only their values. */
export function readCells(book: Workbook, sheet: SheetId, area: Area) {
	// All at once, because that is much cheaper than cell by cell.
	let results: CellValue[][] | undefined;
	const result = (row: number, col: number) => {
		results ??= book.values(sheet, area);
		return valueText(results[row - area.row]?.[col - area.col]);
	};
	return {
		contents(row: number, col: number): string {
			const content = book.content(sheet, row, col);
			if (content !== "") return content;
			// Filled by a formula. If that comes along, it fills the copy as well.
			const block = book.filledBy(sheet, row, col);
			return block && !contains(area, block) ? result(row, col) : "";
		},
		values(row: number, col: number): string {
			const content = book.content(sheet, row, col);
			const isResult = content.startsWith("=") || book.filledBy(sheet, row, col);
			return isResult ? result(row, col) : content;
		},
	};
}

/** Split a painted block so that hidden rows keep their looks. */
export function paintRows(op: PaintOp, rows: readonly number[]): PaintOp[] {
	return runsOf(rows).map(({ index, at, length }) => ({
		...op,
		row: at,
		grid: op.grid.slice(index, index + length),
	}));
}

export function copyCells(
	book: Workbook,
	sheet: SheetId,
	selected: Area,
	cut: boolean,
	hidden: ReadonlySet<number>,
): CopiedCells | undefined {
	const area = selected.rows * selected.cols > 5_000 ? usedPart(book, sheet, selected) : selected;
	if (area.rows * area.cols > MAX_COPY_CELLS) return undefined;
	const rows = visibleParts(area, hidden).flatMap((part) =>
		Array.from({ length: part.rows }, (_, index) => part.row + index),
	);
	if (rows.length === 0) return undefined;
	const paint = book.capturePaint(sheet, area);
	const text = readRows(rows, area, (row, col) => book.displayText(sheet, row, col));
	const cells = readCells(book, sheet, area);
	return {
		text: formatDelimited(text, "\t"),
		sheet,
		area,
		rows,
		contents: readRows(rows, area, cells.contents),
		values: readRows(rows, area, cells.values),
		paint: { ...paint, grid: rows.map((row) => paint.grid[row - area.row] ?? []) },
		cut,
	};
}

export interface Paste {
	ops: Op[];
	area: Area;
}

/**
 * Operations that paste `text` at the selection, using `copied` if it is the same
 * text. Rows that a filter hides are passed over, never overwritten unseen. With
 * `valuesOnly`, formulas and formatting stay behind.
 */
export function pasteCells(
	text: string,
	copied: CopiedCells | undefined,
	book: Workbook,
	sheet: SheetId,
	target: Area,
	hidden: ReadonlySet<number>,
	valuesOnly = false,
): Paste | undefined {
	const own = copied && copied.text === text.replaceAll("\r\n", "\n") ? copied : undefined;
	const source = (valuesOnly ? own?.values : own?.contents) ?? parseDelimited(text, "\t");
	const height = source.length;
	const width = Math.max(0, ...source.map((row) => row.length));
	if (height === 0 || width === 0) return undefined;
	// A selection that is a multiple of the source is filled with repeats of it.
	const selected = visibleParts(target, hidden).reduce((sum, part) => sum + part.rows, 0);
	const repeats = !own?.cut && selected > 0 && selected % height === 0 && target.cols % width === 0;
	const cols = repeats ? target.cols : width;
	const count = repeats ? selected : height;
	if (count * cols > MAX_COPY_CELLS) return undefined;
	const rows = visibleRowsFrom(target.row, count, hidden);
	const last = rows.at(-1) ?? target.row;
	const area = { row: target.row, col: target.col, rows: last - target.row + 1, cols };
	const cells = rows.flatMap((row, index) =>
		Array.from({ length: cols }, (_, offset): CellInput => {
			const r = index % height;
			const c = offset % width;
			const col = area.col + offset;
			const value = source[r]?.[c] ?? "";
			if (!own || own.cut || valuesOnly) return [row, col, value];
			const down = row - (own.rows[r] ?? row);
			return [row, col, offsetFormula(value, down, col - c - own.area.col)];
		}),
	);
	const ops: Op[] = [];
	if (own?.cut) {
		const blank = readRows(own.rows, own.area, (row, col): CellInput => [row, col, ""]).flat();
		ops.push({ t: "input", sheet: own.sheet, cells: blank });
	}
	if (own && !valuesOnly) {
		const { palette, grid } = own.paint;
		const looks = rows.map((_, index) =>
			Array.from({ length: cols }, (_, offset) => grid[index % height]?.[offset % width] ?? 0),
		);
		const paint: PaintOp = {
			t: "paint",
			sheet,
			row: area.row,
			col: area.col,
			palette,
			grid: looks,
		};
		ops.push(...paintRows(paint, rows));
	}
	ops.push({ t: "input", sheet, cells });
	if (own?.cut && own.sheet === sheet) {
		// Comments go where their cell went.
		for (const { id, cell } of book.extras(sheet).threads) {
			if (!cell || !contains(own.area, cell)) continue;
			const row = rows[own.rows.indexOf(cell.row)];
			if (row === undefined) continue;
			const col = cell.col - own.area.col + area.col;
			ops.push({ t: "moveComment", sheet, thread: id, cell: { row, col } });
		}
	}
	return { ops, area };
}
