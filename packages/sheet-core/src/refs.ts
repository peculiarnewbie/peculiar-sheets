import { getTokens } from "@peculiarnewbie/ironcalc-wasm";
import { type Area, type Axis, axisLimit, MAX_COLS, MAX_ROWS } from "./ops";

// Formula text rewriting driven by the engine's own tokenizer. Function names
// such as LOG10, string literals and quoted sheet names are therefore never
// mistaken for cell references.

export interface CellRef {
	row: number;
	col: number;
}

export function columnName(col: number): string {
	let rest = col;
	let name = "";
	while (rest > 0) {
		rest -= 1;
		name = String.fromCharCode(65 + (rest % 26)) + name;
		rest = Math.floor(rest / 26);
	}
	return name;
}

export function columnNumber(name: string): number {
	let result = 0;
	for (const char of name.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
	return result;
}

export function cellName(ref: CellRef): string {
	return `${columnName(ref.col)}${ref.row}`;
}

/** An area as it is written in formulas: "B2", or "A1:C9". */
export function areaName({ row, col, rows, cols }: Area): string {
	const first = cellName({ row, col });
	return rows * cols === 1
		? first
		: `${first}:${cellName({ row: row + rows - 1, col: col + cols - 1 })}`;
}

export function areaBetween(a: CellRef, b: CellRef): Area {
	const row = Math.min(a.row, b.row);
	const col = Math.min(a.col, b.col);
	return { row, col, rows: Math.abs(a.row - b.row) + 1, cols: Math.abs(a.col - b.col) + 1 };
}

/** Reads "B20" or "A1:C9", with or without dollar signs. */
export function parseArea(text: string): Area | undefined {
	const corners = text.split(":").map((part): CellRef | undefined => {
		const match = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(part);
		if (!match?.[1] || !match[2]) return undefined;
		return {
			row: Math.min(Math.max(1, Number(match[2])), MAX_ROWS),
			col: Math.min(columnNumber(match[1]), MAX_COLS),
		};
	});
	const [from, to = from] = corners;
	return from && to && corners.length <= 2 ? areaBetween(from, to) : undefined;
}

/** One side of a reference. A missing row means "whole column", and vice versa. */
interface Corner {
	col?: number;
	row?: number;
	colLocked: boolean;
	rowLocked: boolean;
}

function parseCorner(text: string): Corner | undefined {
	const match = /^(\$?)([A-Za-z]{1,3})?(\$?)(\d{1,7})?$/.exec(text);
	if (!match || (!match[2] && !match[4])) return undefined;
	const letters = match[2];
	const digits = match[4];
	return {
		...(letters ? { col: columnNumber(letters) } : {}),
		...(digits ? { row: Number(digits) } : {}),
		colLocked: Boolean(letters) && match[1] === "$",
		rowLocked: letters ? match[3] === "$" : match[1] === "$",
	};
}

function printCorner(corner: Corner): string {
	const col =
		corner.col === undefined ? "" : `${corner.colLocked ? "$" : ""}${columnName(corner.col)}`;
	const row = corner.row === undefined ? "" : `${corner.rowLocked ? "$" : ""}${corner.row}`;
	return col + row;
}

function inSheet(corner: Corner): boolean {
	const { row, col } = corner;
	return (
		(row === undefined || (row >= 1 && row <= MAX_ROWS)) &&
		(col === undefined || (col >= 1 && col <= MAX_COLS))
	);
}

interface FoundReference {
	/** Sheet name when written explicitly. */
	sheet: string | undefined;
	corners: Corner[];
	/** Everything before the first corner: spaces, and the sheet's name as written. */
	prefix: string;
	/** Where it is written, in characters after the equals sign. */
	start: number;
	end: number;
}

/** The sheet's name as formulas write it, with quotes where they are needed. */
export function sheetPrefix(name: string): string {
	const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$|^[rc]\d*/i.test(name);
	return plain ? `${name}!` : `'${name.replaceAll("'", "''")}'!`;
}

/** Offsets count Unicode scalar values, not UTF-16 units, as the tokenizer does. */
function* findReferences(chars: readonly string[]): Generator<FoundReference> {
	for (const { token, start, end } of getTokens(chars.join(""))) {
		if (typeof token !== "object" || !("Reference" in token || "Range" in token)) continue;
		const raw = chars.slice(start, end).join("");
		const bang = raw.lastIndexOf("!");
		const leading = /^\s*/.exec(raw)?.[0] ?? "";
		const prefix = bang >= 0 ? raw.slice(0, bang + 1) : leading;
		const corners = raw
			.slice(prefix.length)
			.split(":")
			.map((part) => parseCorner(part.trim()));
		if (!corners.every((corner) => corner !== undefined)) continue;
		const named = "Range" in token ? token.Range.sheet : token.Reference.sheet;
		yield { sheet: named ?? undefined, corners, prefix, start, end };
	}
}

/** Replace each reference; the callback returns new corners or text, or undefined to keep it. */
function rewriteReferences(
	formula: string,
	rewrite: (reference: FoundReference) => Corner[] | string | undefined,
): string {
	if (!formula.startsWith("=")) return formula;
	const chars = Array.from(formula.slice(1));
	let output = "=";
	let copied = 0;
	for (const reference of findReferences(chars)) {
		const next = rewrite(reference);
		if (next === undefined) continue;
		output += chars.slice(copied, reference.start).join("");
		output += typeof next === "string" ? next : reference.prefix + next.map(printCorner).join(":");
		copied = reference.end;
	}
	return output + chars.slice(copied).join("");
}

export interface FormulaReference {
	/** The part of the formula's text it takes up, without spaces around it. */
	start: number;
	end: number;
	/** Sheet name when written explicitly. */
	sheet?: string;
	area: Area;
}

/** The cells a formula refers to, in the order written. The formula may be unfinished. */
export function formulaReferences(formula: string): FormulaReference[] {
	if (!formula.startsWith("=")) return [];
	const chars = Array.from(formula.slice(1));
	const offsets = [1];
	for (const char of chars) offsets.push((offsets.at(-1) ?? 0) + char.length);
	return [...findReferences(chars)].flatMap(({ sheet, corners, prefix, start, end }) => {
		const [from, to = from] = corners;
		if (!from || !to || !corners.every(inSheet)) return [];
		const [top, bottom] = [from.row ?? 1, to.row ?? MAX_ROWS].sort((a, b) => a - b);
		const [left, right] = [from.col ?? 1, to.col ?? MAX_COLS].sort((a, b) => a - b);
		if (!top || !bottom || !left || !right) return [];
		const spaces = prefix.length - prefix.trimStart().length;
		return [
			{
				start: (offsets[start] ?? 0) + spaces,
				end: offsets[end] ?? formula.length,
				...(sheet === undefined ? {} : { sheet }),
				area: { row: top, col: left, rows: bottom - top + 1, cols: right - left + 1 },
			},
		];
	});
}

/** Relative references move with the formula, as in copy/paste and fill. */
export function offsetFormula(formula: string, rows: number, cols: number): string {
	if (rows === 0 && cols === 0) return formula;
	return rewriteReferences(formula, ({ corners }) => {
		const next = corners.map((corner) => ({
			...corner,
			...(corner.row === undefined || corner.rowLocked ? {} : { row: corner.row + rows }),
			...(corner.col === undefined || corner.colLocked ? {} : { col: corner.col + cols }),
		}));
		return next.every(inSheet) ? next : "#REF!";
	});
}

const isInside = (area: Area, row: number, col: number) =>
	row >= area.row && row < area.row + area.rows && col >= area.col && col < area.col + area.cols;

/**
 * A formula as Google Sheets puts it on the clipboard: `R[0]C[-1]` is the cell to the
 * left. Undefined if it uses anything but cells of `block`, which is what gets copied:
 * where it is pasted, other cells would be in those places.
 */
export function toRelative(formula: string, at: CellRef, block: Area): string | undefined {
	let isComplete = !/#REF!/i.test(formula);
	const text = rewriteReferences(formula, ({ sheet, corners }) => {
		const places = corners.map(({ row, col, rowLocked, colLocked }) => {
			const isKnown = row !== undefined && col !== undefined && !rowLocked && !colLocked;
			if (!isKnown || !isInside(block, row, col)) return undefined;
			return `R[${row - at.row}]C[${col - at.col}]`;
		});
		if (sheet !== undefined || places.includes(undefined)) isComplete = false;
		return places.join(":");
	});
	return isComplete ? text : undefined;
}

const RELATIVE =
	/"(?:[^"]|"")*"|(?<![\w.])(?:R\[(-?\d+)\]C\[(-?\d+)\]|(?:R\d+|R\[-?\d+\])?(?:C\d+|C\[-?\d+\])|R\[-?\d+\]|R\d+)(?![\w.(])|['!]/g;

/** Reads what `toRelative` writes, with the same limits. */
export function fromRelative(formula: string, at: CellRef, block: Area): string | undefined {
	let isComplete = true;
	const text = formula.replace(RELATIVE, (found, down?: string, across?: string) => {
		if (found.startsWith('"')) return found;
		const cell = { row: at.row + Number(down), col: at.col + Number(across) };
		// Anything else is a fixed place, a whole row or column, or on another sheet.
		if (down === undefined || !isInside(block, cell.row, cell.col)) isComplete = false;
		return isComplete ? cellName(cell) : found;
	});
	return isComplete ? text : undefined;
}

/** References to the sheet `from` name it `to` instead. */
export function renameInFormula(formula: string, from: string, to: string): string {
	return rewriteReferences(formula, ({ sheet, corners, prefix }) => {
		if (sheet?.toLowerCase() !== from.toLowerCase()) return undefined;
		const leading = /^\s*/.exec(prefix)?.[0] ?? "";
		return leading + sheetPrefix(to) + corners.map(printCorner).join(":");
	});
}

interface FoundName {
	name: string;
	/** Where it is written, in characters after the equals sign. */
	start: number;
	end: number;
}

/** Words that are neither functions nor cells. */
function* findNames(chars: readonly string[]): Generator<FoundName> {
	const tokens = getTokens(chars.join(""));
	for (const [index, { token, start, end }] of tokens.entries()) {
		if (typeof token !== "object" || !("Ident" in token)) continue;
		if (tokens[index + 1]?.token === "LeftParenthesis") continue;
		const spaces = /^\s*/.exec(chars.slice(start, end).join(""))?.[0].length ?? 0;
		yield { name: token.Ident, start: start + spaces, end };
	}
}

/** The names a formula uses, such as `price`, in the order written. */
export function formulaNames(formula: string): FoundName[] {
	if (!formula.startsWith("=")) return [];
	const chars = Array.from(formula.slice(1));
	const offset = (count: number) => 1 + chars.slice(0, count).join("").length;
	return [...findNames(chars)].map(({ name, start, end }) => ({
		name,
		start: offset(start),
		end: offset(end),
	}));
}

/** Uses of the name `from` say `to` instead. */
export function renameNameInFormula(formula: string, from: string, to: string): string {
	if (!formula.startsWith("=")) return formula;
	let text = formula;
	for (const { name, start, end } of formulaNames(formula).reverse()) {
		if (name.toLowerCase() !== from.toLowerCase()) continue;
		text = text.slice(0, start) + to + text.slice(end);
	}
	return text;
}

export interface StructuralChange {
	kind: "insert" | "remove";
	axis: Axis;
	at: number;
	count: number;
	/** Name of the sheet whose rows or columns change. */
	sheetName: string;
}

export interface ShiftedFormula {
	text: string;
	/** A range lost an end but survives. The engine alone would write #REF! here. */
	shrunk: boolean;
}

/** Keep references pointing at the same cells across an insert or removal. */
export function shiftFormula(
	formula: string,
	hostSheetName: string,
	change: StructuralChange,
): ShiftedFormula {
	const { axis, at, count } = change;
	const last = at + count - 1;
	const target = change.sheetName.toLowerCase();
	let shrunk = false;
	const text = rewriteReferences(formula, ({ sheet, corners }) => {
		if ((sheet ?? hostSheetName).toLowerCase() !== target) return undefined;
		const positions = corners.map((corner) => corner[axis]);
		const first = positions[0];
		const second = positions.length > 1 ? positions[1] : first;
		if (first === undefined || second === undefined) return undefined;
		let low = Math.min(first, second);
		let high = Math.max(first, second);
		if (change.kind === "insert") {
			if (low >= at) low += count;
			if (high >= at) high += count;
			if (high > axisLimit(axis)) return "#REF!";
		} else {
			if (low >= at && high <= last) return "#REF!";
			if ((low >= at && low <= last) || (high >= at && high <= last)) shrunk = true;
			low = low > last ? low - count : Math.min(low, at);
			high = high > last ? high - count : Math.min(high, at - 1);
		}
		const ordered = first <= second ? [low, high] : [high, low];
		return corners.map((corner, index) => ({ ...corner, [axis]: ordered[index] ?? low }));
	});
	return { text, shrunk };
}
