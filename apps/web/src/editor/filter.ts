import type { Area, CellRef, SheetId, Workbook } from "@peculiarnewbie/sheet-core";
import { usedPart } from "./clipboard";

const NOTHING: ReadonlySet<number> = new Set();

/** The block of filled cells around a cell, ending at blank rows and columns. */
export function dataRegion(book: Workbook, sheet: SheetId, cell: CellRef): Area {
	const extent = book.extent(sheet);
	let top = cell.row;
	let bottom = cell.row;
	let left = cell.col;
	let right = cell.col;
	const isFilled = (row: number, col: number) =>
		row >= 1 && col >= 1 && book.content(sheet, row, col) !== "";
	// Corners count, too, or a table with a gap in it would fall apart.
	const rowIsFilled = (row: number) => {
		for (let col = left - 1; col <= right + 1; col++) if (isFilled(row, col)) return true;
		return false;
	};
	const colIsFilled = (col: number) => {
		for (let row = top - 1; row <= bottom + 1; row++) if (isFilled(row, col)) return true;
		return false;
	};
	for (let before = ""; before !== `${top},${bottom},${left},${right}`; ) {
		before = `${top},${bottom},${left},${right}`;
		while (top > 1 && rowIsFilled(top - 1)) top -= 1;
		while (bottom < extent.rows && rowIsFilled(bottom + 1)) bottom += 1;
		while (left > 1 && colIsFilled(left - 1)) left -= 1;
		while (right < extent.cols && colIsFilled(right + 1)) right += 1;
	}
	return { row: top, col: left, rows: bottom - top + 1, cols: right - left + 1 };
}

/** The cells an action on a whole table is about: what is selected, or the table around it. */
export function tableAt(book: Workbook, sheet: SheetId, selected: Area, active: CellRef): Area {
	const used = usedPart(book, sheet, selected);
	return used.rows > 1 ? used : dataRegion(book, sheet, active);
}

/** Whether the first row looks like headings: text above something that differs from it. */
export function hasHeader(book: Workbook, sheet: SheetId, area: Area): boolean {
	const [first = [], second = []] = book.values(sheet, { ...area, rows: Math.min(2, area.rows) });
	if (!first.some(({ kind }) => kind === "text")) return false;
	if (first.some(({ kind }) => kind !== "text" && kind !== "empty")) return false;
	return first.some(({ kind }, index) => {
		const below = second[index]?.kind ?? "empty";
		const isBold = (row: number) => Boolean(book.style(sheet, row, area.col + index).font.b);
		return (
			kind === "text" &&
			((below !== "text" && below !== "empty") || (isBold(area.row) && !isBold(area.row + 1)))
		);
	});
}

/** The filter's cells, with rows that were added right below it since. */
export function filteredArea(book: Workbook, sheet: SheetId): Area | undefined {
	const area = book.extras(sheet).filter?.area;
	if (!area) return undefined;
	const last = book.extent(sheet).rows;
	let { rows } = area;
	const isFilled = (row: number) => {
		for (let col = area.col; col < area.col + area.cols; col++) {
			if (book.content(sheet, row, col) !== "") return true;
		}
		return false;
	};
	while (area.row + rows <= last && isFilled(area.row + rows)) rows += 1;
	return { ...area, rows };
}

/** Rows the sheet's filter hides, in ascending order. */
export function hiddenRows(book: Workbook, sheet: SheetId): ReadonlySet<number> {
	const columns = book.extras(sheet).filter?.columns ?? [];
	const area = columns.length > 0 ? filteredArea(book, sheet) : undefined;
	if (!area) return NOTHING;
	const unwanted = columns.map(({ col, hidden }) => ({ col, texts: new Set(hidden) }));
	const result = new Set<number>();
	const last = Math.min(area.row + area.rows - 1, book.extent(sheet).rows);
	for (let row = area.row + 1; row <= last; row++) {
		if (unwanted.some(({ col, texts }) => texts.has(book.displayText(sheet, row, col)))) {
			result.add(row);
		}
	}
	return result;
}

/** The texts a filtered column shows, each with the number of rows showing it. */
export function columnTexts(
	book: Workbook,
	sheet: SheetId,
	col: number,
): { text: string; count: number }[] {
	const area = filteredArea(book, sheet);
	if (!area) return [];
	const counts = new Map<string, number>();
	for (let row = area.row + 1; row < area.row + area.rows; row++) {
		const text = book.displayText(sheet, row, col);
		counts.set(text, (counts.get(text) ?? 0) + 1);
	}
	const collator = new Intl.Collator(undefined, { numeric: true });
	return [...counts]
		.map(([text, count]) => ({ text, count }))
		.sort(
			(a, b) => Number(a.text === "") - Number(b.text === "") || collator.compare(a.text, b.text),
		);
}

/** The parts of an area whose rows are on show. */
export function visibleParts(area: Area, hidden: ReadonlySet<number>): Area[] {
	const parts: Area[] = [];
	const end = area.row + area.rows;
	let from = area.row;
	for (const row of hidden) {
		if (row < from || row >= end) continue;
		if (row > from) parts.push({ ...area, row: from, rows: row - from });
		from = row + 1;
	}
	if (from < end) parts.push({ ...area, row: from, rows: end - from });
	return parts;
}

/** The first `count` rows from `row` on that are on show. */
export function visibleRowsFrom(row: number, count: number, hidden: ReadonlySet<number>): number[] {
	const rows: number[] = [];
	for (let at = row; rows.length < count; at++) if (!hidden.has(at)) rows.push(at);
	return rows;
}
