import {
	type Area,
	type CellInput,
	type CellRef,
	type CellValue,
	createId,
	describeMoment,
	formatDelimited,
	type Op,
	offsetFormula,
	overlaps,
	type PaintOp,
	parseDelimited,
	runsOf,
	type SheetId,
	type Workbook,
	wouldChange,
} from "@peculiarnewbie/sheet-core";
import { visibleParts, visibleRowsFrom } from "./filter";
import { contains, coveredCells } from "./geometry";

export const MAX_COPY_CELLS = 500_000;
/** As a table for other apps, more cells than this would keep the browser busy for too long. */
const MAX_TABLE_CELLS = 100_000;

/** Cells to paste, wherever they come from. */
export interface CellBlock {
	/** What to type, row by row. All rows are equally long. */
	contents: string[][];
	/** How the cells look: for each one, which entry of the palette. */
	paint?: Pick<PaintOp, "palette" | "grid">;
	/** Merged cells, counted from 0 at the top left. Absent if the source can't tell. */
	merges?: Area[];
	/** Where the cells were, so that formulas can follow them. */
	origin?: { rows: number[]; col: number };
}

/** What was copied, with everything plain text cannot carry. */
export interface CopiedCells {
	id: string;
	text: string;
	sheet: SheetId;
	area: Area;
	/** The rows of `area` that were copied: those a filter does not hide. */
	rows: number[];
	contents: string[][];
	/** The same with results in place of formulas. */
	values: string[][];
	/** What the cells show, and what is behind it unless they are too many for a table. */
	shown: string[][];
	results?: CellValue[][];
	paint: PaintOp;
	/** Counted from 0 at the top left. */
	merges: Area[];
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
export function readCells(
	book: Workbook,
	sheet: SheetId,
	area: Area,
	/** The block's values, if they are known already. */
	results?: CellValue[][],
) {
	const result = (row: number, col: number) => {
		// All at once, because that is much cheaper than cell by cell.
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
	const shown = readRows(rows, area, (row, col) => book.displayText(sheet, row, col));
	const isTable = rows.length * area.cols <= MAX_TABLE_CELLS;
	const results = isTable ? book.values(sheet, area) : undefined;
	const cells = readCells(book, sheet, area, results);
	const merges = book.merges(sheet).flatMap((merge): Area[] => {
		const row = rows.indexOf(merge.row);
		const isWhole = row >= 0 && rows[row + merge.rows - 1] === merge.row + merge.rows - 1;
		if (!isWhole || merge.col < area.col || merge.col + merge.cols > area.col + area.cols)
			return [];
		return [{ ...merge, row, col: merge.col - area.col }];
	});
	return {
		id: createId(),
		text: formatDelimited(shown, "\t"),
		sheet,
		area,
		rows,
		merges,
		contents: readRows(rows, area, cells.contents),
		values: readRows(rows, area, cells.values),
		shown,
		...(results ? { results: rows.map((row) => results[row - area.row] ?? []) } : {}),
		paint: { ...paint, grid: rows.map((row) => paint.grid[row - area.row] ?? []) },
		cut,
	};
}

/** The copied cells as they were, or only their values. */
export function copiedBlock(copied: CopiedCells, valuesOnly: boolean): CellBlock {
	if (valuesOnly) return { contents: copied.values };
	const { contents, paint, merges, rows, area } = copied;
	return { contents, paint, merges, origin: { rows, col: area.col } };
}

export function textBlock(text: string): CellBlock {
	const rows = parseDelimited(text, "\t");
	const width = Math.max(0, ...rows.map((row) => row.length));
	return { contents: rows.map((row) => Array.from({ length: width }, (_, col) => row[col] ?? "")) };
}

export interface Paste {
	ops: Op[];
	area: Area;
}

/**
 * Operations that paste a block at the selection. Rows that a filter hides are passed
 * over, never overwritten unseen. If the block was cut, `cut` says from where. Undefined
 * if there is nothing to paste, or too much.
 */
export function pasteCells(
	block: CellBlock,
	book: Workbook,
	sheet: SheetId,
	target: Area,
	hidden: ReadonlySet<number>,
	cut?: CopiedCells,
): Paste | undefined {
	const { contents, paint, origin } = block;
	const height = contents.length;
	const width = contents[0]?.length ?? 0;
	if (height === 0 || width === 0) return undefined;
	// A selection that is a multiple of the source is filled with repeats of it.
	const selected = visibleParts(target, hidden).reduce((sum, part) => sum + part.rows, 0);
	const repeats = !cut && selected > 0 && selected % height === 0 && target.cols % width === 0;
	const cols = repeats ? target.cols : width;
	const count = repeats ? selected : height;
	if (count * cols > MAX_COPY_CELLS) return undefined;
	const rows = visibleRowsFrom(target.row, count, hidden);
	const last = rows.at(-1) ?? target.row;
	const area = { row: target.row, col: target.col, rows: last - target.row + 1, cols };
	const textAt = (index: number, offset: number) =>
		contents[index % height]?.[offset % width] ?? "";

	// Merged cells here give way to those of the block, or to text that would end up under them.
	const isSingle = height * width === 1;
	const here = book.merges(sheet).filter((merge) => overlaps(merge, area));
	const places = new Map(rows.map((row, index) => [row, index]));
	const hides = (merge: Area) => {
		const part = Array.from({ length: merge.rows * merge.cols }, (_, index) => index).slice(1);
		return part.some((index) => {
			const place = places.get(merge.row + Math.floor(index / merge.cols));
			const offset = merge.col + (index % merge.cols) - area.col;
			return place !== undefined && offset >= 0 && offset < cols && textAt(place, offset) !== "";
		});
	};
	const split = new Set(
		isSingle ? [] : here.filter((merge) => block.merges !== undefined || hides(merge)),
	);
	const isCovered = coveredCells(
		area,
		here.filter((merge) => !split.has(merge)),
	);

	const cells = rows.flatMap((row, index) =>
		Array.from({ length: cols }, (_, offset): CellInput => {
			const col = area.col + offset;
			const text = textAt(index, offset);
			if (!origin || cut) return [row, col, text];
			const down = row - (origin.rows[index % height] ?? row);
			return [row, col, offsetFormula(text, down, col - (offset % width) - origin.col)];
		}).filter(([row, col]) => !isCovered({ row, col })),
	);
	const ops: Op[] = [];
	if (cut) {
		const wasCovered = coveredCells(cut.area, book.merges(cut.sheet));
		const blank = readRows(cut.rows, cut.area, (row, col): CellInput => [row, col, ""])
			.flat()
			.filter(([row, col]) => !wasCovered({ row, col }));
		ops.push({ t: "input", sheet: cut.sheet, cells: blank });
	}
	for (const merge of split) ops.push({ t: "unmerge", sheet, area: merge });
	if (paint) {
		const { palette, grid } = paint;
		const looks = rows.map((_, index) =>
			Array.from({ length: cols }, (_, offset) => grid[index % height]?.[offset % width] ?? 0),
		);
		const op: PaintOp = { t: "paint", sheet, row: area.row, col: area.col, palette, grid: looks };
		ops.push(...paintRows(op, rows));
	}
	ops.push({ t: "input", sheet, cells });
	if (!isSingle) {
		for (const { at, size } of repeated(block.merges ?? [], { count, cols, height, width })) {
			const row = rows[at.row];
			// One that a hidden row runs through can't be put back together.
			if (row === undefined || rows[at.row + size.rows - 1] !== row + size.rows - 1) continue;
			ops.push({ t: "merge", sheet, area: { ...size, row, col: area.col + at.col } });
		}
	}
	if (cut && cut.sheet === sheet) {
		// Comments go where their cell went.
		for (const { id, cell } of book.extras(sheet).threads) {
			if (!cell || !contains(cut.area, cell)) continue;
			const row = rows[cut.rows.indexOf(cell.row)];
			if (row === undefined) continue;
			const col = cell.col - cut.area.col + area.col;
			ops.push({ t: "moveComment", sheet, thread: id, cell: { row, col } });
		}
	}
	return { ops, area };
}

/** The merged cells of a block, once for every time it is repeated. */
function* repeated(
	merges: readonly Area[],
	size: { count: number; cols: number; height: number; width: number },
): Generator<{ at: CellRef; size: Pick<Area, "rows" | "cols"> }> {
	for (let down = 0; down < size.count; down += size.height) {
		for (let across = 0; across < size.cols; across += size.width) {
			for (const { row, col, rows, cols } of merges) {
				yield { at: { row: row + down, col: col + across }, size: { rows, cols } };
			}
		}
	}
}
