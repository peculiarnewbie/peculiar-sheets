import {
	type Area,
	type CellInput,
	type LinkInput,
	type Op,
	type PaintOp,
	type SortOp,
	type StructuralOp,
	sheetOf,
} from "./ops";
import { type CellRef, offsetFormula } from "./refs";
import { overlaps, runsOf, shiftArea } from "./shift";
import type { CellValue } from "./workbook";

// Sorting is stored as the order of the rows, not as their new contents. An edit
// someone makes to a row at the same moment can then follow it to its new place.

/** Where each row of the sorted block went: the reverse of `order`. */
export function destinations(order: readonly number[]): number[] {
	const result = new Array<number>(order.length).fill(0);
	order.forEach((source, target) => {
		result[source] = target;
	});
	return result;
}

// ── Working out an order ───────────────────────────────────────────────────

export interface SortKey {
	/** The column to sort by, one value per row. */
	values: readonly CellValue[];
	descending: boolean;
}

const RANK: Record<CellValue["kind"], number> = {
	number: 0,
	date: 0,
	text: 1,
	boolean: 2,
	error: 3,
	empty: 4,
};
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function compare(a: CellValue, b: CellValue): number {
	if ("number" in a && "number" in b) return a.number - b.number;
	if ("text" in a && "text" in b && a.kind === b.kind) return collator.compare(a.text, b.text);
	return RANK[a.kind] - RANK[b.kind];
}

/**
 * The order that sorts these rows, by the first key and then, among equals, by the
 * next. Rows equal in every key stay as they are. Blanks go last either way.
 */
export function sortedOrder(keys: readonly SortKey[]): number[] {
	const blank: CellValue = { kind: "empty" };
	return Array.from({ length: keys[0]?.values.length ?? 0 }, (_, index) => index).sort(
		(left, right) => {
			for (const { values, descending } of keys) {
				const a = values[left] ?? blank;
				const b = values[right] ?? blank;
				const result = compare(a, b);
				if (result === 0) continue;
				const hasBlank = a.kind === "empty" || b.kind === "empty";
				return descending && !hasBlank ? -result : result;
			}
			return left - right;
		},
	);
}

// ── Concurrent edits ───────────────────────────────────────────────────────

function rowAfter(sort: SortOp, places: readonly number[], row: number): number {
	const place = places[row - sort.area.row];
	return place === undefined ? row : sort.area.row + place;
}

export function cellAfterSort(sort: SortOp, places: readonly number[], cell: CellRef): CellRef {
	const { col, cols } = sort.area;
	const inside = cell.col >= col && cell.col < col + cols;
	return inside ? { ...cell, row: rowAfter(sort, places, cell.row) } : cell;
}

/** Cut a block into the part whose rows moved and the parts beside, above and below it. */
function split(area: Area, sort: SortOp): { moved: Area; rest: Area[] } | undefined {
	if (!overlaps(area, sort.area)) return undefined;
	const row = Math.max(area.row, sort.area.row);
	const col = Math.max(area.col, sort.area.col);
	const endRow = Math.min(area.row + area.rows, sort.area.row + sort.area.rows);
	const endCol = Math.min(area.col + area.cols, sort.area.col + sort.area.cols);
	const moved = { row, col, rows: endRow - row, cols: endCol - col };
	const rest = [
		{ ...area, rows: row - area.row },
		{ ...area, row: endRow, rows: area.row + area.rows - endRow },
		{ ...moved, col: area.col, cols: col - area.col },
		{ ...moved, col: endCol, cols: area.col + area.cols - endCol },
	];
	return { moved, rest: rest.filter(({ rows, cols }) => rows > 0 && cols > 0) };
}

const rowsOf = (area: Area) => Array.from({ length: area.rows }, (_, index) => area.row + index);

function areasAfter(area: Area, sort: SortOp, places: readonly number[]): Area[] {
	const parts = split(area, sort);
	// A block with every sorted row in it covers the same cells as before.
	if (!parts || parts.moved.rows === sort.area.rows) return [area];
	const rows = rowsOf(parts.moved)
		.map((row) => rowAfter(sort, places, row))
		.sort((a, b) => a - b);
	const moved = runsOf(rows).map(({ at, length }) => ({ ...parts.moved, row: at, rows: length }));
	return [...parts.rest, ...moved];
}

function paintAfter(op: PaintOp, sort: SortOp, places: readonly number[]): PaintOp[] {
	const area = { row: op.row, col: op.col, rows: op.grid.length, cols: op.grid[0]?.length ?? 0 };
	const parts = split(area, sort);
	if (!parts) return [op];
	const cut = ({ row, col, rows, cols }: Area, from = row): PaintOp => ({
		...op,
		row,
		col,
		grid: op.grid
			.slice(from - op.row, from - op.row + rows)
			.map((cells) => cells.slice(col - op.col, col - op.col + cols)),
	});
	const moved = rowsOf(parts.moved).map((from) =>
		cut({ ...parts.moved, row: rowAfter(sort, places, from), rows: 1 }, from),
	);
	moved.sort((a, b) => a.row - b.row);
	const joined = runsOf(moved.map(({ row }) => row)).flatMap(({ index, length }): PaintOp[] => {
		const [first, ...others] = moved.slice(index, index + length);
		return first
			? [{ ...first, grid: [...first.grid, ...others.flatMap(({ grid }) => grid)] }]
			: [];
	});
	return [...parts.rest.map((part) => cut(part)), ...joined];
}

function sortAfterSort(op: SortOp, sort: SortOp, places: readonly number[]): Op[] {
	if (!overlaps(op.area, sort.area)) return [op];
	const { row, col, rows, cols } = sort.area;
	const same =
		op.area.row === row && op.area.col === col && op.area.rows === rows && op.area.cols === cols;
	// Two people sorted the same block: the later one gets the order they asked for.
	// Blocks that partly overlap have no such answer, so the earlier sort stands.
	return same ? [{ ...op, order: op.order.map((source) => places[source] ?? source) }] : [];
}

/** Restate an operation written without knowledge of `sort`, so it can run after it. */
export function transformOverSort(op: Op, sort: SortOp): Op[] {
	if (sheetOf(op) !== sort.sheet) return [op];
	const places = destinations(sort.order);
	const move = (cell: CellRef) => cellAfterSort(sort, places, cell);
	switch (op.t) {
		case "input":
			return [
				{
					...op,
					cells: op.cells.map(([row, col, text, ...format]): CellInput => {
						const to = move({ row, col });
						return [to.row, col, offsetFormula(text, to.row - row, 0), ...format];
					}),
				},
			];
		case "link":
			return [
				{
					...op,
					cells: op.cells.map(([row, col, link]): LinkInput => [move({ row, col }).row, col, link]),
				},
			];
		case "style":
		case "border":
			return areasAfter(op.area, sort, places).map((area) => ({ ...op, area }));
		case "paint":
			return paintAfter(op, sort, places);
		case "merge":
			// Merging clears all cells but the first, and these are now other people's.
			if (op.area.rows > 1 && overlaps(op.area, sort.area)) return [];
			return [{ ...op, area: { ...op.area, ...move(op.area), cols: op.area.cols } }];
		case "sort":
			return sortAfterSort(op, sort, places);
		case "insert":
			return op.axis === "row" && op.at > sort.area.row
				? [{ ...op, at: rowAfter(sort, places, op.at) }]
				: [op];
		case "remove": {
			if (op.axis === "col") return [op];
			const rows = Array.from({ length: op.count }, (_, i) => rowAfter(sort, places, op.at + i));
			// Last part first, so that the others' positions still hold when they run.
			return runsOf(rows.sort((a, b) => a - b))
				.map(({ at, length }) => ({ ...op, at, count: length }))
				.reverse();
		}
		case "comment":
			return [op.cell ? { ...op, cell: move(op.cell) } : op];
		case "moveComment":
			return [{ ...op, cell: move(op.cell) }];
		default:
			return [op];
	}
}

/** Restate a sort so it can run after rows or columns were inserted or removed. */
export function shiftSort(op: SortOp, change: StructuralOp): Op[] {
	const area = shiftArea(op.area, change);
	if (!area) return [];
	const { row, rows } = op.area;
	if (change.axis === "col" || area.rows === rows) return [{ ...op, area }];
	const start = change.at - row;
	if (change.t === "insert") {
		if (area.rows < rows + change.count) return []; // Rows fell off the end of the sheet.
		// New rows are not part of what was sorted; they stay where they were put.
		const others = op.order.map((source) => (source >= start ? source + change.count : source));
		const added = Array.from({ length: change.count }, (_, index) => start + index);
		return [{ ...op, area, order: others.toSpliced(start, 0, ...added) }];
	}
	const from = Math.max(0, start);
	const removed = rows - area.rows;
	const order = op.order
		.filter((source) => source < from || source >= from + removed)
		.map((source) => (source >= from + removed ? source - removed : source));
	return [{ ...op, area, order }];
}
