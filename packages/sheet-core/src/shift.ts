import { type Area, axisLimit, type StructuralOp } from "./ops";
import type { CellRef } from "./refs";

// Where things end up when rows or columns are inserted or removed.

export interface Span {
	from: number;
	to: number;
}

export function shiftSpan(span: Span, change: StructuralOp): Span | undefined {
	const { at, count } = change;
	if (change.t === "insert") {
		const limit = axisLimit(change.axis);
		const from = span.from >= at ? span.from + count : span.from;
		const to = span.to >= at ? span.to + count : span.to;
		return from > limit ? undefined : { from, to: Math.min(to, limit) };
	}
	const last = at + count - 1;
	const from = span.from > last ? span.from - count : Math.min(span.from, at);
	const to = span.to > last ? span.to - count : Math.min(span.to, at - 1);
	return from > to ? undefined : { from, to };
}

export function shiftArea(area: Area, change: StructuralOp): Area | undefined {
	if (change.axis === "row") {
		const span = shiftSpan({ from: area.row, to: area.row + area.rows - 1 }, change);
		return span && { ...area, row: span.from, rows: span.to - span.from + 1 };
	}
	const span = shiftSpan({ from: area.col, to: area.col + area.cols - 1 }, change);
	return span && { ...area, col: span.from, cols: span.to - span.from + 1 };
}

export function shiftCell(cell: CellRef, change: StructuralOp): CellRef | undefined {
	const moved = shiftArea({ ...cell, rows: 1, cols: 1 }, change);
	return moved && { row: moved.row, col: moved.col };
}

export function overlaps(a: Area, b: Area): boolean {
	return (
		a.row < b.row + b.rows &&
		b.row < a.row + a.rows &&
		a.col < b.col + b.cols &&
		b.col < a.col + a.cols
	);
}

/** Grow an area until it cuts through no merged cell. */
export function includeMerges(area: Area, merges: readonly Area[]): Area {
	let result = area;
	for (let changed = true; changed; ) {
		changed = false;
		for (const merge of merges) {
			const row = Math.min(result.row, merge.row);
			const col = Math.min(result.col, merge.col);
			const rows = Math.max(result.row + result.rows, merge.row + merge.rows) - row;
			const cols = Math.max(result.col + result.cols, merge.col + merge.cols) - col;
			const touches =
				merge.row < result.row + result.rows &&
				result.row < merge.row + merge.rows &&
				merge.col < result.col + result.cols &&
				result.col < merge.col + merge.cols;
			if (touches && (rows !== result.rows || cols !== result.cols)) {
				result = { row, col, rows, cols };
				changed = true;
			}
		}
	}
	return result;
}

export interface Run {
	/** Position in the list the run was made from. */
	index: number;
	at: number;
	length: number;
}

/** Group a list of positions into stretches where each is one more than the last. */
export function runsOf(positions: readonly number[]): Run[] {
	const runs: Run[] = [];
	positions.forEach((at, index) => {
		const run = runs.at(-1);
		if (run && run.at + run.length === at) run.length += 1;
		else runs.push({ index, at, length: 1 });
	});
	return runs;
}
