import type { Area, SheetId } from "./ops";
import type { Workbook } from "./workbook";

const NOTHING: ReadonlySet<number> = new Set();

/** The filter's cells, with rows that were added right below it since. */
export function filteredArea(book: Workbook, sheet: SheetId): Area | undefined {
	const area = book.extras(sheet).filter?.area;
	if (!area) return undefined;
	const last = book.used(sheet).rows;
	let { rows } = area;
	const isFilled = (row: number) => {
		for (let col = area.col; col < area.col + area.cols; col++) {
			if (!book.isEmpty(sheet, row, col)) return true;
		}
		return false;
	};
	while (area.row + rows <= last && isFilled(area.row + rows)) rows += 1;
	return { ...area, rows };
}

/** For `Workbook.hiddenRows`, which keeps the answer. */
export function findHiddenRows(book: Workbook, sheet: SheetId): ReadonlySet<number> {
	const columns = book.extras(sheet).filter?.columns ?? [];
	const area = columns.length > 0 ? filteredArea(book, sheet) : undefined;
	if (!area) return NOTHING;
	const unwanted = columns.map(({ col, hidden }) => ({ col, texts: new Set(hidden) }));
	const result = new Set<number>();
	const last = Math.min(area.row + area.rows - 1, book.used(sheet).rows);
	for (let row = area.row + 1; row <= last; row++) {
		if (unwanted.some(({ col, texts }) => texts.has(book.displayText(sheet, row, col)))) {
			result.add(row);
		}
	}
	return result;
}
