import {
	type CellInput,
	DEFAULT_LOCALE,
	localInput,
	type SheetId,
	type Workbook,
} from "@peculiarnewbie/sheet-core";

export interface FindOptions {
	matchCase: boolean;
	/** The whole cell must match, not just a part of it. */
	wholeCell: boolean;
	/** Look at formulas themselves, not only at their results. */
	formulas: boolean;
}

export interface Match {
	sheet: SheetId;
	row: number;
	col: number;
}

function pattern(query: string, options: FindOptions): RegExp {
	const literal = query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
	return new RegExp(
		options.wholeCell ? `^(?:${literal})$` : literal,
		options.matchCase ? "g" : "gi",
	);
}

/** What somebody would type to get this cell, whose content is known already. */
function typedText(book: Workbook, { sheet, row, col }: Match, content: string): string {
	return book.locale.id === DEFAULT_LOCALE ? content : book.editText(sheet, row, col);
}

/** Cells that show the text, row by row, leaving out those that are out of sight. */
export function findCells(
	book: Workbook,
	sheet: SheetId,
	query: string,
	options: FindOptions,
	hidden: ReadonlySet<number>,
): Match[] {
	if (query === "") return [];
	const wanted = pattern(query, options);
	const matches: Match[] = [];
	for (const [row, col, content] of book.contents(sheet)) {
		if (hidden.has(row)) continue;
		const isFormula = content.startsWith("=");
		const found =
			book.displayText(sheet, row, col).search(wanted) >= 0 ||
			((!isFormula || options.formulas) &&
				typedText(book, { sheet, row, col }, content).search(wanted) >= 0);
		if (!found || book.isHidden(sheet, "row", row) || book.isHidden(sheet, "col", col)) continue;
		matches.push({ sheet, row, col });
	}
	return matches.sort((a, b) => a.row - b.row || a.col - b.col);
}

/**
 * New contents for the matches. Results of formulas, and text that only comes from
 * a number's format, cannot be replaced; those matches are left out.
 */
export function replaceCells(
	book: Workbook,
	matches: readonly Match[],
	query: string,
	replacement: string,
	options: FindOptions,
): Map<SheetId, CellInput[]> {
	const wanted = pattern(query, options);
	const result = new Map<SheetId, CellInput[]>();
	for (const { sheet, row, col } of matches) {
		const content = book.content(sheet, row, col);
		if (content.startsWith("=") && !options.formulas) continue;
		const typed = typedText(book, { sheet, row, col }, content);
		const next = typed.replace(wanted, () => replacement);
		if (next === typed) continue;
		const cells = result.get(sheet) ?? [];
		cells.push(localInput(row, col, next, book.locale));
		result.set(sheet, cells);
	}
	return result;
}
