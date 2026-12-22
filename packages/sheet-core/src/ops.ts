import type { CellStyle } from "@peculiarnewbie/ironcalc-wasm";
import { Result, type Result as ResultType } from "better-result";
import { InvalidOpError } from "./errors";
import type { CellRef } from "./refs";

// Every document change, local or remote, is one of these operations. Rows and
// columns are 1-based, as in A1 notation. `sheet` is the engine's stable sheet
// id, never a tab position, so reordering tabs cannot redirect an edit.

export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;
const MAX_TEXT = 50_000;
const MAX_CELLS = 500_000;
const MAX_STYLED_CELLS = 5_000_000;
const MAX_OPS = 20_000;
const MAX_ID = 64;
const MAX_MESSAGE = 5_000;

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
/** Rearranges the rows of a block. Row heights and other columns stay as they are. */
export interface SortOp {
	t: "sort";
	sheet: SheetId;
	area: Area;
	/** For each row of the block, from 0, which of its old rows ends up there. */
	order: number[];
}

/** One filter per sheet, shared by everyone. Its first row holds the headings. */
export interface Filter {
	area: Area;
	columns: FilterColumn[];
}
/** Hides the rows whose cell in this column shows one of these texts. */
export interface FilterColumn {
	col: number;
	hidden: string[];
}
export interface FilterOp {
	t: "filter";
	sheet: SheetId;
	filter: Filter | null;
}

export const CHART_KINDS = ["column", "bar", "line", "area", "pie", "scatter"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];
export interface Chart {
	id: string;
	kind: ChartKind;
	title: string;
	/** Series on top of each other instead of side by side. */
	stacked: boolean;
	/** The cells it shows, one series per column. Absent once they were deleted. */
	area?: Area;
	/** The first row names the series. */
	header: boolean;
	/** The first column names the points. */
	labels: boolean;
	/** The cell under its top left corner, and how far into the cell, in pixels. */
	cell: CellRef;
	dx: number;
	dy: number;
	width: number;
	height: number;
}
export type ChartOp =
	| { t: "chart"; sheet: SheetId; chart: Chart }
	| { t: "removeChart"; sheet: SheetId; id: string };

export interface Message {
	id: string;
	/** Filled in by the server. People without an account have no id. */
	author: { id?: string; name: string };
	at: number;
	text: string;
}
export interface Thread {
	id: string;
	/** Absent once its row or column was deleted. */
	cell?: CellRef;
	resolved: boolean;
	messages: Message[];
}
export type CommentOp =
	| { t: "comment"; sheet: SheetId; thread: string; cell?: CellRef; message: Message }
	| { t: "reply"; sheet: SheetId; thread: string; message: Message }
	| { t: "resolve"; sheet: SheetId; thread: string; resolved: boolean }
	| { t: "moveComment"; sheet: SheetId; thread: string; cell: CellRef }
	| { t: "removeComment"; sheet: SheetId; thread: string };

/** Changes to what a sheet holds besides cells. */
export type ExtraOp = FilterOp | ChartOp | CommentOp;
/**
 * Formulas name the sheets they refer to. `was` is the name before the change,
 * filled in as it is applied, so that formulas written meanwhile can follow.
 */
export type SheetOp =
	| { t: "addSheet" }
	| { t: "removeSheet"; sheet: SheetId; was?: string }
	| { t: "duplicateSheet"; sheet: SheetId }
	| { t: "renameSheet"; sheet: SheetId; name: string; was?: string }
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
	| SortOp
	| ExtraOp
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

export function isExtraOp(op: Op): op is ExtraOp {
	switch (op.t) {
		case "filter":
		case "chart":
		case "removeChart":
		case "comment":
		case "reply":
		case "resolve":
		case "moveComment":
		case "removeComment":
			return true;
		default:
			return false;
	}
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

const flag = (value: unknown) =>
	typeof value === "boolean" ? value : fail("expected true or false");
function identifier(value: unknown): string {
	return text(value, MAX_ID, "id") || fail("id must not be empty");
}
function cellRef(value: unknown): CellRef {
	const raw = fields(value);
	return { row: row(raw.row), col: col(raw.col) };
}
function filter(value: unknown): Filter {
	const raw = fields(value);
	return {
		area: area(raw.area),
		columns: list(raw.columns, MAX_COLS, "columns").map((entry) => {
			const column = fields(entry);
			const hidden = list(column.hidden, MAX_CELLS, "hidden values");
			return { col: col(column.col), hidden: hidden.map((item) => text(item, MAX_TEXT, "value")) };
		}),
	};
}
function chart(value: unknown): Chart {
	const raw = fields(value);
	return {
		id: identifier(raw.id),
		kind: oneOf(raw.kind, CHART_KINDS, "chart"),
		title: text(raw.title, 200, "title"),
		stacked: flag(raw.stacked),
		...(raw.area === undefined ? {} : { area: area(raw.area) }),
		header: flag(raw.header),
		labels: flag(raw.labels),
		cell: cellRef(raw.cell),
		dx: int(raw.dx, 0, 10_000, "offset"),
		dy: int(raw.dy, 0, 10_000, "offset"),
		width: int(raw.width, 100, 4_000, "width"),
		height: int(raw.height, 80, 4_000, "height"),
	};
}
function message(value: unknown): Message {
	const raw = fields(value);
	const author = fields(raw.author);
	return {
		id: identifier(raw.id),
		author: {
			...(author.id === undefined ? {} : { id: identifier(author.id) }),
			name: text(author.name, 200, "name"),
		},
		at: int(raw.at, 0, Number.MAX_SAFE_INTEGER, "time"),
		text: text(raw.text, MAX_MESSAGE, "comment") || fail("comment must not be empty"),
	};
}
function order(value: unknown, length: number): number[] {
	const result = list(value, length, "order").map((entry) => int(entry, 0, length - 1, "row"));
	if (result.length !== length || new Set(result).size !== length) {
		fail("order must name every row once");
	}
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
		case "sort": {
			const target = area(raw.area);
			if (target.rows * target.cols > MAX_CELLS) fail("area is too large to sort");
			return { t: "sort", sheet, area: target, order: order(raw.order, target.rows) };
		}
		case "filter":
			return { t: "filter", sheet, filter: raw.filter === null ? null : filter(raw.filter) };
		case "chart":
			return { t: "chart", sheet, chart: chart(raw.chart) };
		case "removeChart":
			return { t: "removeChart", sheet, id: identifier(raw.id) };
		case "comment":
			return {
				t: "comment",
				sheet,
				thread: identifier(raw.thread),
				...(raw.cell === undefined ? {} : { cell: cellRef(raw.cell) }),
				message: message(raw.message),
			};
		case "reply":
			return { t: "reply", sheet, thread: identifier(raw.thread), message: message(raw.message) };
		case "resolve": {
			const thread = identifier(raw.thread);
			return { t: "resolve", sheet, thread, resolved: flag(raw.resolved) };
		}
		case "moveComment": {
			const thread = identifier(raw.thread);
			return { t: "moveComment", sheet, thread, cell: cellRef(raw.cell) };
		}
		case "removeComment":
			return { t: "removeComment", sheet, thread: identifier(raw.thread) };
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
