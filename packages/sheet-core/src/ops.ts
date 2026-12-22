import type { CellStyle } from "@ironcalc/wasm";
import { Result, type Result as ResultType } from "better-result";
import { InvalidOpError } from "./errors";

// Every document change, local or remote, is one of these operations. Rows and
// columns are 1-based, as in A1 notation. `sheet` is the engine's stable sheet
// id, never a tab position, so reordering tabs cannot redirect an edit.

export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;
const MAX_TEXT = 50_000;
const MAX_CELLS = 500_000;
const MAX_STYLED_CELLS = 5_000_000;
const MAX_OPS = 2_000;

export type SheetId = number;
export type Axis = "row" | "col";
export type { CellStyle };

export interface Area {
	row: number;
	col: number;
	rows: number;
	cols: number;
}

export const STYLE_PATHS = [
	"font.b",
	"font.i",
	"font.u",
	"font.strike",
	"font.color",
	"font.size",
	"fill.color",
	"num_fmt",
	"alignment.horizontal",
	"alignment.vertical",
	"alignment.wrap_text",
] as const;
export type StylePath = (typeof STYLE_PATHS)[number];

export const BORDER_KINDS = [
	"All",
	"Inner",
	"Outer",
	"Top",
	"Right",
	"Bottom",
	"Left",
	"None",
] as const;
export type BorderKind = (typeof BORDER_KINDS)[number];

export type CellInput = [row: number, col: number, text: string];

export interface InputOp {
	t: "input";
	sheet: SheetId;
	cells: CellInput[];
}
export interface StyleOp {
	t: "style";
	sheet: SheetId;
	area: Area;
	path: StylePath;
	value: string;
}
/** Whole-cell styles for a block: undo of formatting, and paste with formatting. */
export interface PaintOp {
	t: "paint";
	sheet: SheetId;
	row: number;
	col: number;
	palette: CellStyle[];
	/** Palette index per cell, rectangular. */
	grid: number[][];
}
export interface BorderOp {
	t: "border";
	sheet: SheetId;
	area: Area;
	kind: BorderKind;
	color: string;
}
export interface InsertOp {
	t: "insert";
	sheet: SheetId;
	axis: Axis;
	at: number;
	count: number;
}
export interface RemoveOp {
	t: "remove";
	sheet: SheetId;
	axis: Axis;
	at: number;
	count: number;
}
export interface SizeOp {
	t: "size";
	sheet: SheetId;
	axis: Axis;
	from: number;
	to: number;
	px: number;
}
export interface FreezeOp {
	t: "freeze";
	sheet: SheetId;
	axis: Axis;
	count: number;
}
export interface MergeOp {
	t: "merge" | "unmerge";
	sheet: SheetId;
	area: Area;
}
export type SheetOp =
	| { t: "addSheet" }
	| { t: "removeSheet"; sheet: SheetId }
	| { t: "duplicateSheet"; sheet: SheetId }
	| { t: "renameSheet"; sheet: SheetId; name: string }
	| { t: "moveSheet"; sheet: SheetId; to: number };

export type StructuralOp = InsertOp | RemoveOp;
export type Op =
	| InputOp
	| StyleOp
	| PaintOp
	| BorderOp
	| StructuralOp
	| SizeOp
	| FreezeOp
	| MergeOp
	| SheetOp;

export function isStructural(op: Op): op is StructuralOp {
	return op.t === "insert" || op.t === "remove";
}

export function isSheetOp(op: Op): op is SheetOp {
	return (
		op.t === "addSheet" ||
		op.t === "removeSheet" ||
		op.t === "duplicateSheet" ||
		op.t === "renameSheet" ||
		op.t === "moveSheet"
	);
}

export function axisLimit(axis: Axis): number {
	return axis === "row" ? MAX_ROWS : MAX_COLS;
}

// ── Validation of operations received from the network ───────────────────────

type Fields = Record<string, unknown>;

class Malformed extends Error {}

function fail(message: string): never {
	throw new Malformed(message);
}
function fields(value: unknown): Fields {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		fail("expected an object");
	return value as Fields;
}
function int(value: unknown, min: number, max: number, label: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
		fail(`${label} must be an integer from ${min} to ${max}`);
	}
	return value;
}
function text(value: unknown, max: number, label: string): string {
	if (typeof value !== "string" || value.length > max) fail(`${label} must be text up to ${max}`);
	return value;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
	const found = allowed.find((candidate) => candidate === value);
	return found ?? fail(`${label} is not supported`);
}
function list(value: unknown, max: number, label: string): unknown[] {
	if (!Array.isArray(value) || value.length > max) fail(`${label} must be a list up to ${max}`);
	return value;
}
const row = (value: unknown) => int(value, 1, MAX_ROWS, "row");
const col = (value: unknown) => int(value, 1, MAX_COLS, "column");
const axis = (value: unknown) => oneOf<Axis>(value, ["row", "col"], "axis");

function area(value: unknown): Area {
	const raw = fields(value);
	const result = { row: row(raw.row), col: col(raw.col), rows: row(raw.rows), cols: col(raw.cols) };
	if (result.row + result.rows - 1 > MAX_ROWS || result.col + result.cols - 1 > MAX_COLS) {
		fail("area is outside the sheet");
	}
	if (result.rows * result.cols > MAX_STYLED_CELLS) fail("area is too large");
	return result;
}
function color(value: unknown): string {
	const result = text(value, 7, "color");
	if (result !== "" && !/^#[0-9a-f]{6}$/i.test(result)) fail("color must be #rrggbb");
	return result;
}

function parseOp(value: unknown): Op {
	const raw = fields(value);
	if (raw.t === "addSheet") return { t: "addSheet" };
	const sheet = int(raw.sheet, 0, 0xffff_ffff, "sheet");
	switch (raw.t) {
		case "input":
			return {
				t: "input",
				sheet,
				cells: list(raw.cells, MAX_CELLS, "cells").map((cell): CellInput => {
					const parts = list(cell, 3, "cell");
					return [row(parts[0]), col(parts[1]), text(parts[2], MAX_TEXT, "cell text")];
				}),
			};
		case "style": {
			const path = oneOf(raw.path, STYLE_PATHS, "style");
			const value = path.endsWith("color") ? color(raw.value) : text(raw.value, 200, "style value");
			return { t: "style", sheet, area: area(raw.area), path, value };
		}
		case "paint": {
			const palette = list(raw.palette, 5_000, "palette").map((entry) => {
				fields(entry);
				// The engine deserializes this strictly and rejects a malformed style.
				return entry as CellStyle;
			});
			const width = list(list(raw.grid, MAX_ROWS, "grid")[0], MAX_COLS, "grid row").length;
			const rows = list(raw.grid, MAX_ROWS, "grid");
			if (width === 0 || rows.length * width > MAX_CELLS) fail("grid has an unsupported size");
			const grid = rows.map((entry) => {
				const cells = list(entry, width, "grid row");
				if (cells.length !== width) fail("grid must be rectangular");
				return cells.map((index) => int(index, 0, palette.length - 1, "palette index"));
			});
			const target = { row: row(raw.row), col: col(raw.col) };
			if (target.row + grid.length - 1 > MAX_ROWS || target.col + width - 1 > MAX_COLS) {
				fail("grid is outside the sheet");
			}
			return { t: "paint", sheet, ...target, palette, grid };
		}
		case "border":
			return {
				t: "border",
				sheet,
				area: area(raw.area),
				kind: oneOf(raw.kind, BORDER_KINDS, "border"),
				color: color(raw.color),
			};
		case "insert":
		case "remove": {
			const along = axis(raw.axis);
			const limit = axisLimit(along);
			const at = int(raw.at, 1, limit, "position");
			return {
				t: raw.t,
				sheet,
				axis: along,
				at,
				count: int(raw.count, 1, limit - at + 1, "count"),
			};
		}
		case "size": {
			const along = axis(raw.axis);
			const from = int(raw.from, 1, axisLimit(along), "from");
			const to = int(raw.to, from, axisLimit(along), "to");
			return { t: "size", sheet, axis: along, from, to, px: int(raw.px, 2, 2_000, "size") };
		}
		case "freeze":
			return { t: "freeze", sheet, axis: axis(raw.axis), count: int(raw.count, 0, 100, "count") };
		case "merge":
		case "unmerge":
			return { t: raw.t, sheet, area: area(raw.area) };
		case "removeSheet":
		case "duplicateSheet":
			return { t: raw.t, sheet };
		case "renameSheet":
			return { t: "renameSheet", sheet, name: text(raw.name, 31, "sheet name") };
		case "moveSheet":
			return { t: "moveSheet", sheet, to: int(raw.to, 0, 10_000, "position") };
		default:
			return fail("unknown operation");
	}
}

/** Decode operations from untrusted JSON. */
export function parseOps(value: unknown): ResultType<Op[], InvalidOpError> {
	return Result.try({
		try: () => list(value, MAX_OPS, "operations").map(parseOp),
		catch: (cause) =>
			new InvalidOpError({
				message: cause instanceof Malformed ? cause.message : "invalid operation",
			}),
	});
}
