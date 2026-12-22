import {
	type Area,
	type CellInput,
	formatDelimited,
	type Op,
	offsetFormula,
	type PaintOp,
	parseDelimited,
	type SheetId,
	type Workbook,
} from "@peculiarnewbie/sheet-core";

const MAX_COPY_CELLS = 500_000;

/** What was copied, with the formulas and formatting plain text cannot carry. */
export interface CopiedCells {
	text: string;
	sheet: SheetId;
	area: Area;
	contents: string[][];
	paint: PaintOp;
	cut: boolean;
}

function mapArea<T>(area: Area, read: (row: number, col: number) => T): T[][] {
	return Array.from({ length: area.rows }, (_, r) =>
		Array.from({ length: area.cols }, (_, c) => read(area.row + r, area.col + c)),
	);
}

/** Drop rows and columns past the last content, so copying a whole column stays cheap. */
export function usedPart(book: Workbook, sheet: SheetId, area: Area): Area {
	const extent = book.extent(sheet);
	return {
		...area,
		rows: Math.max(1, Math.min(area.rows, extent.rows - area.row + 1)),
		cols: Math.max(1, Math.min(area.cols, extent.cols - area.col + 1)),
	};
}

export function copyCells(
	book: Workbook,
	sheet: SheetId,
	selected: Area,
	cut: boolean,
): CopiedCells | undefined {
	const area = selected.rows * selected.cols > 5_000 ? usedPart(book, sheet, selected) : selected;
	if (area.rows * area.cols > MAX_COPY_CELLS) return undefined;
	const text = mapArea(area, (row, col) => book.displayText(sheet, row, col));
	return {
		text: formatDelimited(text, "\t"),
		sheet,
		area,
		contents: mapArea(area, (row, col) => book.content(sheet, row, col)),
		paint: book.capturePaint(sheet, area),
		cut,
	};
}

export interface Paste {
	ops: Op[];
	area: Area;
}

/** Operations that paste `text` at the selection, using `copied` if it is the same text. */
export function pasteCells(
	text: string,
	copied: CopiedCells | undefined,
	sheet: SheetId,
	target: Area,
): Paste | undefined {
	const own = copied && copied.text === text.replaceAll("\r\n", "\n") ? copied : undefined;
	const source = own?.contents ?? parseDelimited(text, "\t");
	const height = source.length;
	const width = Math.max(0, ...source.map((row) => row.length));
	if (height === 0 || width === 0) return undefined;
	// A selection that is a multiple of the source is filled with repeats of it.
	const repeats = !own?.cut && target.rows % height === 0 && target.cols % width === 0;
	const area = {
		row: target.row,
		col: target.col,
		rows: repeats ? target.rows : height,
		cols: repeats ? target.cols : width,
	};
	if (area.rows * area.cols > MAX_COPY_CELLS) return undefined;
	const cells = mapArea(area, (row, col): CellInput => {
		const r = (row - area.row) % height;
		const c = (col - area.col) % width;
		const value = source[r]?.[c] ?? "";
		if (!own || own.cut) return [row, col, value];
		return [row, col, offsetFormula(value, row - r - own.area.row, col - c - own.area.col)];
	}).flat();
	const ops: Op[] = [];
	if (own?.cut) {
		ops.push({
			t: "input",
			sheet: own.sheet,
			cells: mapArea(own.area, (row, col): CellInput => [row, col, ""]).flat(),
		});
	}
	if (own) {
		const { palette, grid } = own.paint;
		ops.push({
			t: "paint",
			sheet,
			row: area.row,
			col: area.col,
			palette,
			grid: mapArea(
				area,
				(row, col) => grid[(row - area.row) % height]?.[(col - area.col) % width] ?? 0,
			),
		});
	}
	ops.push({ t: "input", sheet, cells });
	return { ops, area };
}
