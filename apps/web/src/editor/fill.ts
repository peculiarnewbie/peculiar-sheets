import {
	type Area,
	type Axis,
	type CellInput,
	type CellRef,
	copyRules,
	createId,
	type fillLine,
	type Op,
	type SheetId,
	type Workbook,
} from "@peculiarnewbie/sheet-core";
import { changedLinks, paintRows, readCells } from "./clipboard";
import { dataRegion, visibleParts } from "./filter";
import { coveredCells } from "./geometry";

/**
 * Operations that write the cells of `source` on into `target`, which extends it along
 * one axis. `line` decides what to write: the rest of a series, or the same again.
 */
export function spread(
	book: Workbook,
	sheet: SheetId,
	source: Area,
	target: Area,
	hidden: ReadonlySet<number>,
	line: typeof fillLine,
): Op[] {
	const vertical = target.cols === source.cols && target.col === source.col;
	const axis: Axis = vertical ? "row" : "col";
	const [length, width] = vertical ? [source.rows, source.cols] : [source.cols, source.rows];
	const count = (vertical ? target.rows : target.cols) - length;
	if (count <= 0) return [];
	const backwards = vertical ? target.row < source.row : target.col < source.col;
	const read = readCells(book, sheet, source);
	const isCovered = coveredCells(target, book.merges(sheet));
	const cells: CellInput[] = [];
	for (let across = 0; across < width; across++) {
		const at = (offset: number): CellRef =>
			vertical
				? { row: source.row + offset, col: source.col + across }
				: { row: source.row + across, col: source.col + offset };
		const contents = Array.from({ length }, (_, offset) => {
			const { row, col } = at(offset);
			return read.contents(row, col);
		});
		line(contents, count, backwards ? -1 : 1, axis).forEach((text, offset) => {
			const cell = at(backwards ? -1 - offset : length + offset);
			if (!hidden.has(cell.row) && !isCovered(cell)) cells.push([cell.row, cell.col, text]);
		});
	}
	const paint = book.capturePaint(sheet, source);
	const wrap = (value: number, size: number) => ((value % size) + size) % size;
	const shown = visibleParts(target, hidden).flatMap((part) =>
		Array.from({ length: part.rows }, (_, index) => part.row + index),
	);
	const grid = shown.map((row) => {
		const looks = paint.grid[wrap(row - source.row, source.rows)] ?? [];
		return Array.from({ length: target.cols }, (_, c) => {
			return looks[wrap(target.col + c - source.col, source.cols)] ?? 0;
		});
	});
	const linkAt = new Map(
		book.links(sheet, source).map(([row, col, link]) => [`${row},${col}`, link]),
	);
	const links = changedLinks(book, sheet, target, cells, true, (row, col) => {
		const from = {
			row: wrap(row - source.row, source.rows),
			col: wrap(col - source.col, source.cols),
		};
		return linkAt.get(`${source.row + from.row},${source.col + from.col}`);
	});
	const { rules } = book.extras(sheet);
	const painted = paintRows({ ...paint, row: target.row, col: target.col, grid }, shown);
	return [
		...painted,
		{ t: "input", sheet, cells },
		// Attaching a link changes how its cell looks.
		...(links.length > 0 ? [{ t: "link" as const, sheet, cells: links }, ...painted] : []),
		// A filter's hidden rows would tear the areas of conditional formatting apart.
		...(shown.length === target.rows
			? copyRules(
					{ sheet, rules },
					{ sheet, rules },
					{ from: source, to: target, start: source },
					createId,
				)
			: []),
	];
}

/**
 * How far down a double click on the fill handle goes: as far as the table around the
 * cells, but not over anything that is there already.
 */
export function fillEnd(
	book: Workbook,
	sheet: SheetId,
	source: Area,
	hidden: ReadonlySet<number>,
): Area | undefined {
	const table = dataRegion(book, sheet, source);
	let last = source.row + source.rows - 1;
	const isFree = (row: number) =>
		hidden.has(row) ||
		Array.from({ length: source.cols }, (_, c) => source.col + c).every((col) =>
			book.isEmpty(sheet, row, col),
		);
	while (last + 1 < table.row + table.rows && isFree(last + 1)) last += 1;
	const rows = last - source.row + 1;
	return rows > source.rows ? { ...source, rows } : undefined;
}
