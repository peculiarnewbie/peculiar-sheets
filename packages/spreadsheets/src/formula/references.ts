import type { CellRange, CellValue, VisualCellAddress } from "../types";
import { toNumber } from "../core/brands";
import { normalizeRange } from "../core/selection";

export function columnIndexToLetters(col: number): string {
	let index = col;
	let letters = "";

	do {
		const remainder = index % 26;
		letters = String.fromCharCode(65 + remainder) + letters;
		index = Math.floor(index / 26) - 1;
	} while (index >= 0);

	return letters;
}

export function lettersToColumnIndex(text: string): number {
	let result = 0;

	for (const char of text.toUpperCase()) {
		result = result * 26 + (char.charCodeAt(0) - 64);
	}

	return result - 1;
}

export function addressToA1(address: VisualCellAddress): string {
	return `${columnIndexToLetters(toNumber(address.col))}${toNumber(address.row) + 1}`;
}

export function rangeToA1(range: CellRange): string {
	const normalized = normalizeRange(range);
	const start = addressToA1(normalized.start);
	const end = addressToA1(normalized.end);
	return start === end ? start : `${start}:${end}`;
}

export function isFormulaText(text: string): boolean {
	return text.startsWith("=");
}

export function isFormulaValue(value: CellValue): boolean {
	return typeof value === "string" && isFormulaText(value);
}

/**
 * Move a formula's relative references, as filling and copying do. A reference
 * that would leave the sheet becomes `#REF!`.
 */
export function shiftFormulaByDelta(formula: string, rowDelta: number, colDelta: number): string {
	if (rowDelta === 0 && colDelta === 0) return formula;
	return rewriteReferences(formula, ({ corners }) => {
		const shifted = corners.map((corner) => ({
			...corner,
			row: corner.row === null || corner.rowAbsolute ? corner.row : corner.row + rowDelta,
			col: corner.col === null || corner.colAbsolute ? corner.col : corner.col + colDelta,
		}));
		const inSheet = shifted.every(({ row, col }) => (row ?? 0) >= 0 && (col ?? 0) >= 0);
		return inSheet ? shifted : null;
	});
}

export function canInsertReferenceAtCaret(
	text: string,
	caret: { start: number; end: number },
): boolean {
	if (!isFormulaText(text)) return false;
	if (caret.start !== caret.end) return false;

	const position = caret.start;
	if (position < 1 || position > text.length) return false;

	let index = position - 1;
	while (index >= 0 && text[index] === " ") {
		index -= 1;
	}

	if (index < 0) return false;

	const previous = text[index];
	if (!previous) return false;

	return "=+-*/^(,:&<>".includes(previous);
}

/** One side of a reference. `A:A` has no row and `5:5` has no column. */
interface ReferenceCorner {
	col: number | null;
	row: number | null;
	colAbsolute: boolean;
	rowAbsolute: boolean;
}

interface FormulaReference {
	/** Sheet name as written, without quotes, or null when there is none. */
	sheet: string | null;
	/** One corner for a cell, two for a range. */
	corners: ReferenceCorner[];
}

const CELL = String.raw`\$?[A-Z]{1,3}\$?[0-9]+`;
const COLUMN = String.raw`\$?[A-Z]{1,3}`;
const ROW = String.raw`\$?[0-9]+`;
/** Rejects the start of a longer name and function names such as LOG10(. */
const REFERENCE_END = String.raw`(?![\p{L}\p{N}_.]|\s*\()`;
const SHEET_PREFIX = String.raw`(?:'(?:[^']|'')*'|(?:\[[^\]]*\])?[\p{L}\p{N}_][\p{L}\p{N}_.]*)!`;

/**
 * Reads a formula left to right. Text, errors, brackets, names and numbers are
 * consumed whole, so nothing inside them is taken for a reference.
 */
const FORMULA_TOKEN = new RegExp(
	[
		String.raw`"(?:[^"]|"")*"`,
		String.raw`#[A-Z][A-Z0-9/]*[!?]?`,
		`(${SHEET_PREFIX})?((?:${CELL}(?::(?:${CELL}|${COLUMN}|${ROW})${REFERENCE_END})?|${COLUMN}:${COLUMN}|${ROW}:${ROW})${REFERENCE_END})`,
		String.raw`\[(?:[^\[\]]|\[[^\]]*\])*\]`,
		String.raw`[\p{L}_\\][\p{L}\p{N}_.\\?]*`,
		String.raw`[0-9]+(?:\.[0-9]*)?(?:E[+-]?[0-9]+)?`,
	].join("|"),
	"giu",
);

function parseCorner(text: string): ReferenceCorner {
	const match = /^(\$?)([A-Z]*)(\$?)([0-9]*)$/i.exec(text);
	if (!match) throw new Error(`Not a cell reference: ${text}`);
	const [, first = "", letters = "", second = "", digits = ""] = match;
	return {
		col: letters ? lettersToColumnIndex(letters) : null,
		row: digits ? Number(digits) - 1 : null,
		colAbsolute: letters !== "" && first === "$",
		rowAbsolute: (letters ? second : first) === "$",
	};
}

function printCorner({ col, row, colAbsolute, rowAbsolute }: ReferenceCorner): string {
	const colText = col === null ? "" : `${colAbsolute ? "$" : ""}${columnIndexToLetters(col)}`;
	const rowText = row === null ? "" : `${rowAbsolute ? "$" : ""}${row + 1}`;
	return colText + rowText;
}

function unquoteSheetName(prefix: string): string {
	const name = prefix.slice(0, -1);
	return name.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name;
}

/**
 * Rewrite each reference of a formula in normalized A1 form. The callback
 * returns the new corners, null for `#REF!`, or undefined to leave it as written.
 */
function rewriteReferences(
	formula: string,
	rewrite: (reference: FormulaReference) => ReferenceCorner[] | null | undefined,
): string {
	if (!isFormulaText(formula)) return formula;
	return formula.replace(FORMULA_TOKEN, (token: string, prefix = "", reference?: string) => {
		if (reference === undefined) return token;
		const corners = reference.split(":").map(parseCorner);
		// There is no row 0; `A0` is a name.
		if (corners.some((corner) => corner.row === -1)) return token;
		const next = rewrite({ sheet: prefix ? unquoteSheetName(prefix) : null, corners });
		if (next === undefined) return token;
		return next === null ? "#REF!" : prefix + next.map(printCorner).join(":");
	});
}

/** Names that decide which references of a formula a row operation touches. */
export interface RowOperationScope {
	/** Sheet whose rows change. References that name it are rewritten. */
	changedSheet?: string;
	/** Sheet holding the formula. Omit when it is the changed sheet. */
	formulaSheet?: string;
}

function touchesChangedSheet(sheet: string | null, scope: RowOperationScope): boolean {
	const changed = scope.changedSheet?.toLowerCase();
	const target = (sheet ?? scope.formulaSheet)?.toLowerCase();
	return target === undefined || target === changed;
}

/** Rewrite the rows a reference spans. `spans` gets them in ascending order. */
function rewriteRows(
	formula: string,
	scope: RowOperationScope,
	spans: (first: number, last: number) => [number, number] | null,
): string {
	return rewriteReferences(formula, ({ sheet, corners }) => {
		if (!touchesChangedSheet(sheet, scope)) return undefined;
		const [start, end = start] = corners;
		if (!start || !end || start.row === null) return corners;
		// `A2:A` runs to the bottom of the sheet, whatever happens to its end.
		const endRow = end.row ?? Number.POSITIVE_INFINITY;
		const next = spans(Math.min(start.row, endRow), Math.max(start.row, endRow));
		if (!next) return null;
		const [startRow, nextEndRow] = start.row <= endRow ? next : [next[1], next[0]];
		return corners.map((corner, index) =>
			corner.row === null ? corner : { ...corner, row: index === 0 ? startRow : nextEndRow },
		);
	});
}

/**
 * Rewrite A1 references in a formula after rows are inserted.
 * References whose 0-indexed row >= insertAtRow are shifted by +count.
 * Matching is case-insensitive and rewritten references are in normalized A1 form.
 */
export function shiftFormulaReferencesForRowInsert(
	formula: string,
	insertAtRow: number,
	count: number,
	scope: RowOperationScope = {},
): string {
	if (count <= 0) return formula;
	const shift = (row: number) => (row >= insertAtRow ? row + count : row);
	return rewriteRows(formula, scope, (first, last) => [shift(first), shift(last)]);
}

/**
 * Rewrite A1 references in a formula after rows are deleted.
 * A range that loses an end shrinks to the rows that are left. A reference with
 * no rows left becomes an explicit #REF! token.
 */
export function shiftFormulaReferencesForRowDelete(
	formula: string,
	deleteAtRow: number,
	count: number,
	scope: RowOperationScope = {},
): string {
	if (count <= 0) return formula;
	const deleteEnd = deleteAtRow + count;
	return rewriteRows(formula, scope, (first, last) => {
		if (first >= deleteAtRow && last < deleteEnd) return null;
		return [
			first >= deleteEnd ? first - count : Math.min(first, deleteAtRow),
			last >= deleteEnd ? last - count : Math.min(last, deleteAtRow - 1),
		];
	});
}

export function parseA1Address(ref: string): { row: number; col: number } | null {
	const match = /^\$?([A-Z]{1,3})\$?([0-9]+)$/i.exec(ref);
	const row = Number(match?.[2]);
	if (!match?.[1] || !(row >= 1)) return null;
	return { row: row - 1, col: lettersToColumnIndex(match[1]) };
}
