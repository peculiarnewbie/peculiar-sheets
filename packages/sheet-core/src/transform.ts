import {
	type Area,
	type Axis,
	axisLimit,
	isStructural,
	type Op,
	type PaintOp,
	type SheetId,
	type StructuralOp,
} from "./ops";
import { shiftFormula } from "./refs";

// Rebasing of concurrent edits. The server applies operations in one order, so
// only positions need adjusting: if someone inserted a row above my edit before
// it arrived, my edit moves down with the row it was aimed at.

export type SheetNames = (sheet: SheetId) => string | undefined;

interface Span {
	from: number;
	to: number;
}

function shiftSpan(span: Span, change: StructuralOp): Span | undefined {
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

function shiftArea(area: Area, change: StructuralOp): Area | undefined {
	if (change.axis === "row") {
		const span = shiftSpan({ from: area.row, to: area.row + area.rows - 1 }, change);
		return span && { ...area, row: span.from, rows: span.to - span.from + 1 };
	}
	const span = shiftSpan({ from: area.col, to: area.col + area.cols - 1 }, change);
	return span && { ...area, col: span.from, cols: span.to - span.from + 1 };
}

/** Split a painted block into runs that stay contiguous after the change. */
function shiftPaint(op: PaintOp, change: StructuralOp): Op[] {
	const byRow = change.axis === "row";
	const start = byRow ? op.row : op.col;
	const length = byRow ? op.grid.length : (op.grid[0]?.length ?? 0);
	const runs: { index: number; at: number; length: number }[] = [];
	for (let index = 0; index < length; index++) {
		const moved = shiftSpan({ from: start + index, to: start + index }, change);
		if (!moved) continue;
		const run = runs.at(-1);
		if (run && run.index + run.length === index && run.at + run.length === moved.from) run.length++;
		else runs.push({ index, at: moved.from, length: 1 });
	}
	return runs.map((run) =>
		byRow
			? { ...op, row: run.at, grid: op.grid.slice(run.index, run.index + run.length) }
			: {
					...op,
					col: run.at,
					grid: op.grid.map((cells) => cells.slice(run.index, run.index + run.length)),
				},
	);
}

function shiftStructural(op: StructuralOp, change: StructuralOp): Op[] {
	const end = change.at + change.count;
	if (op.t === "insert") {
		if (change.t === "insert") {
			return [op.at > change.at ? { ...op, at: op.at + change.count } : op];
		}
		if (op.at >= end) return [{ ...op, at: op.at - change.count }];
		return [op.at > change.at ? { ...op, at: change.at } : op];
	}
	const last = op.at + op.count - 1;
	if (change.t === "insert") {
		if (change.at <= op.at) return [{ ...op, at: op.at + change.count }];
		if (change.at > last) return [op];
		// Never remove rows someone else inserted inside the range. Far part first,
		// so the near part's position is still valid when it runs.
		const near = change.at - op.at;
		return [
			{ ...op, at: change.at + change.count, count: op.count - near },
			{ ...op, count: near },
		];
	}
	const span = shiftSpan({ from: op.at, to: last }, change);
	return span ? [{ ...op, at: span.from, count: span.to - span.from + 1 }] : [];
}

/** Restate `op`, written without knowledge of `against`, so it can run after it. */
export function transform(op: Op, against: Op, names: SheetNames): Op[] {
	if (against.t === "removeSheet") {
		return op.t !== "addSheet" && op.sheet === against.sheet ? [] : [op];
	}
	if (!isStructural(against)) return [op];

	let current = op;
	if (current.t === "input") {
		const hostName = names(current.sheet);
		const sheetName = names(against.sheet);
		if (hostName !== undefined && sheetName !== undefined) {
			const change = { ...against, kind: against.t, sheetName };
			current = {
				...current,
				cells: current.cells.map(([row, col, text]) => [
					row,
					col,
					text.startsWith("=") ? shiftFormula(text, hostName, change).text : text,
				]),
			};
		}
	}
	if (current.t === "addSheet" || current.sheet !== against.sheet) return [current];

	switch (current.t) {
		case "input": {
			const cells = current.cells.flatMap(([row, col, text]): typeof current.cells => {
				const moved = shiftArea({ row, col, rows: 1, cols: 1 }, against);
				return moved ? [[moved.row, moved.col, text]] : [];
			});
			return cells.length > 0 ? [{ ...current, cells }] : [];
		}
		case "style":
		case "border":
		case "merge":
		case "unmerge": {
			const area = shiftArea(current.area, against);
			return area ? [{ ...current, area }] : [];
		}
		case "paint":
			return shiftPaint(current, against);
		case "size": {
			if (current.axis !== against.axis) return [current];
			const span = shiftSpan(current, against);
			return span ? [{ ...current, ...span }] : [];
		}
		case "insert":
		case "remove":
			return current.axis === against.axis ? shiftStructural(current, against) : [current];
		default:
			return [current];
	}
}

function movesOthers(op: Op): boolean {
	return isStructural(op) || op.t === "removeSheet";
}

/**
 * Rebase two concurrent sequences over each other. Returns `left` restated to
 * run after `right`, and `right` restated to run after `left`.
 */
export function rebase(
	left: readonly Op[],
	right: readonly Op[],
	names: SheetNames,
): [left: Op[], right: Op[]] {
	if (!left.some(movesOthers) && !right.some(movesOthers)) return [[...left], [...right]];
	let currentLeft = [...left];
	const nextRight: Op[] = [];
	for (const rightOp of right) {
		let pendingRight: Op[] = [rightOp];
		const nextLeft: Op[] = [];
		for (const leftOp of currentLeft) {
			let pieces: Op[] = [leftOp];
			const afterRight: Op[] = [];
			for (const other of pendingRight) {
				if (!movesOthers(other) && !pieces.some(movesOthers)) {
					afterRight.push(other);
				} else if (pieces.length <= 1) {
					const [piece] = pieces;
					afterRight.push(...(piece ? transform(other, piece, names) : [other]));
					pieces = piece ? transform(piece, other, names) : [];
				} else {
					const [rebasedPieces, rebasedOther] = rebase(pieces, [other], names);
					pieces = rebasedPieces;
					afterRight.push(...rebasedOther);
				}
			}
			nextLeft.push(...pieces);
			pendingRight = afterRight;
		}
		currentLeft = nextLeft;
		nextRight.push(...pendingRight);
	}
	return [currentLeft, nextRight];
}

function footprint(op: Op): { sheet: SheetId; area: Area } | undefined {
	switch (op.t) {
		case "input": {
			let top = Number.POSITIVE_INFINITY;
			let left = Number.POSITIVE_INFINITY;
			let bottom = 0;
			let right = 0;
			for (const [row, col] of op.cells) {
				top = Math.min(top, row);
				bottom = Math.max(bottom, row);
				left = Math.min(left, col);
				right = Math.max(right, col);
			}
			return {
				sheet: op.sheet,
				area: { row: top, col: left, rows: bottom - top + 1, cols: right - left + 1 },
			};
		}
		case "style":
			return { sheet: op.sheet, area: op.area };
		case "paint":
			return {
				sheet: op.sheet,
				area: { row: op.row, col: op.col, rows: op.grid.length, cols: op.grid[0]?.length ?? 0 },
			};
		default:
			return undefined;
	}
}

export function overlaps(a: Area, b: Area): boolean {
	return (
		a.row < b.row + b.rows &&
		b.row < a.row + a.rows &&
		a.col < b.col + b.cols &&
		b.col < a.col + a.cols
	);
}

/** True when applying the two sequences in either order gives the same document. */
export function commutes(left: readonly Op[], right: readonly Op[]): boolean {
	return left.every((a) => {
		const first = footprint(a);
		return (
			first !== undefined &&
			right.every((b) => {
				const second = footprint(b);
				return (
					second !== undefined &&
					(first.sheet !== second.sheet || !overlaps(first.area, second.area))
				);
			})
		);
	});
}

export type { Axis };
