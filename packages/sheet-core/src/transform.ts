import { shiftChart, shiftFilter } from "./extras";
import {
	type Area,
	type CellInput,
	isStructural,
	type LinkInput,
	type NameOp,
	type Op,
	type PaintOp,
	type SheetId,
	type StructuralOp,
	sheetOf,
} from "./ops";
import { renameInFormula, renameNameInFormula, shiftFormula } from "./refs";
import { mapRule, shiftRule } from "./rules";
import { overlaps, shiftArea, shiftCell, shiftSpan } from "./shift";
import { shiftSort, transformOverSort } from "./sort";

// Rebasing of concurrent edits. The server applies operations in one order, so
// only positions need adjusting: if someone inserted a row above my edit before
// it arrived, my edit moves down with the row it was aimed at.

export type SheetNames = (sheet: SheetId) => string | undefined;

export function namesAfter(names: SheetNames, op: Op): SheetNames {
	if (op.t !== "renameSheet") return names;
	return (sheet) => (sheet === op.sheet ? op.name : names(sheet));
}

/** What the sheets were called before `ops`, given what they are called after them. */
export function namesBefore(names: SheetNames, ops: readonly Op[]): SheetNames {
	return ops.reduceRight<SheetNames>((after, op) => {
		if ((op.t !== "renameSheet" && op.t !== "removeSheet") || op.was === undefined) return after;
		const { was } = op;
		return (sheet) => (sheet === op.sheet ? was : after(sheet));
	}, names);
}

/** Note down the names that renamed and removed sheets have before these operations. */
export function recordNames(ops: readonly Op[], names: SheetNames): Op[] {
	let current = names;
	return ops.map((op) => {
		const was = op.t === "renameSheet" || op.t === "removeSheet" ? current(op.sheet) : undefined;
		current = namesAfter(current, op);
		return was === undefined ? op : { ...op, was };
	});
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

function renameSheetIn(op: Op, change: Op & { t: "renameSheet" }): Op {
	const { was, name } = change;
	if (op.t === "renameSheet" && op.sheet === change.sheet) return { ...op, was: name };
	if (op.t === "removeSheet" && op.sheet === change.sheet) return { ...op, was: name };
	return was === undefined ? op : mapFormulas(op, (text) => renameInFormula(text, was, name));
}

/** Rewrites the formulas that an operation writes. `host` is the sheet they are on. */
function mapFormulas(op: Op, change: (formula: string, host?: SheetId) => string): Op {
	switch (op.t) {
		case "input":
			return {
				...op,
				cells: op.cells.map(([row, col, text, ...format]): CellInput => {
					return [row, col, text.startsWith("=") ? change(text, op.sheet) : text, ...format];
				}),
			};
		case "link":
			return {
				...op,
				cells: op.cells.map(([row, col, link]): LinkInput => {
					if (link?.type !== "Internal") return [row, col, link];
					return [row, col, { ...link, location: change(`=${link.location}`, op.sheet).slice(1) }];
				}),
			};
		case "rule": {
			const rule = mapRule(op.rule.rule, (formula) => change(formula, op.sheet));
			return { ...op, rule: { ...op.rule, rule } };
		}
		case "name":
			return op.formula === null ? op : { ...op, formula: change(`=${op.formula}`).slice(1) };
		default:
			return op;
	}
}

const isSameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function renameNameIn(op: Op, against: NameOp, to: string): Op {
	const next = mapFormulas(op, (text) => renameNameInFormula(text, against.name, to));
	if (next.t !== "name" || next.scope !== against.scope || !isSameName(next.name, against.name)) {
		return next;
	}
	return { ...next, name: to };
}

/**
 * Restate `op`, written without knowledge of `against`, so it can run after it.
 * `names` are the names sheets had when both were written.
 */
export function transform(op: Op, against: Op, names: SheetNames): Op[] {
	if (against.t === "removeSheet") {
		const isGone = sheetOf(op) === against.sheet || (op.t === "name" && op.scope === against.sheet);
		return isGone ? [] : [op];
	}
	if (against.t === "name") {
		const { rename } = against;
		return [rename === undefined ? op : renameNameIn(op, against, rename)];
	}
	if (against.t === "renameSheet") return [renameSheetIn(op, against)];
	if (against.t === "sort") return transformOverSort(op, against);
	if (!isStructural(against)) return [op];

	const sheetName = names(against.sheet);
	if (op.t === "rule" && op.sheet === against.sheet) {
		// Its formulas belong to its first cell, which this may remove.
		const rule = shiftRule(op.rule, against, sheetName ?? "");
		return rule ? [{ ...op, rule }] : [];
	}
	const change = { ...against, kind: against.t, sheetName: sheetName ?? "" };
	const current =
		sheetName === undefined
			? op
			: mapFormulas(op, (text, host) => {
					// Names have no sheet of their own: they always say which one they mean.
					const hostName = host === undefined ? "" : names(host);
					return hostName === undefined ? text : shiftFormula(text, hostName, change).text;
				});
	if (sheetOf(current) !== against.sheet) return [current];

	switch (current.t) {
		case "input": {
			const cells = current.cells.flatMap(([row, col, ...typed]): CellInput[] => {
				const moved = shiftCell({ row, col }, against);
				return moved ? [[moved.row, moved.col, ...typed]] : [];
			});
			return cells.length > 0 ? [{ ...current, cells }] : [];
		}
		case "link": {
			const cells = current.cells.flatMap(([row, col, link]): LinkInput[] => {
				const moved = shiftCell({ row, col }, against);
				return moved ? [[moved.row, moved.col, link]] : [];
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
		case "size":
		case "hide": {
			if (current.axis !== against.axis) return [current];
			const span = shiftSpan(current, against);
			return span ? [{ ...current, ...span }] : [];
		}
		case "insert":
		case "remove":
			return current.axis === against.axis ? shiftStructural(current, against) : [current];
		case "sort":
			return shiftSort(current, against);
		case "filter": {
			if (!current.filter) return [current];
			const filter = shiftFilter(current.filter, against);
			return filter ? [{ ...current, filter }] : [];
		}
		case "chart":
			return [{ ...current, chart: shiftChart(current.chart, against) }];
		case "comment": {
			// Without its cell the comment still counts; it is listed as detached.
			const { cell: old, ...rest } = current;
			const cell = old && shiftCell(old, against);
			return [cell ? { ...rest, cell } : rest];
		}
		case "moveComment": {
			const cell = shiftCell(current.cell, against);
			return cell ? [{ ...current, cell }] : [];
		}
		default:
			return [current];
	}
}

function movesOthers(op: Op): boolean {
	return (
		isStructural(op) ||
		op.t === "removeSheet" ||
		op.t === "renameSheet" ||
		op.t === "sort" ||
		(op.t === "name" && op.rename !== undefined)
	);
}

/**
 * Rebase two concurrent sequences over each other. Returns `left` restated to
 * run after `right`, and `right` restated to run after `left`. `names` are the
 * names sheets had before both. Server and browsers do this at different times,
 * so taking the present names instead would let their copies drift apart.
 */
export function rebase(
	left: readonly Op[],
	right: readonly Op[],
	names: SheetNames,
): [left: Op[], right: Op[]] {
	if (!left.some(movesOthers) && !right.some(movesOthers)) return [[...left], [...right]];
	let currentLeft = [...left];
	const nextRight: Op[] = [];
	let namesHere = names;
	for (const rightOp of right) {
		let pendingRight: Op[] = [rightOp];
		const nextLeft: Op[] = [];
		let namesThere = namesHere;
		for (const leftOp of currentLeft) {
			let pieces: Op[] = [leftOp];
			const afterRight: Op[] = [];
			let known = namesThere;
			for (const other of pendingRight) {
				if (!movesOthers(other) && !pieces.some(movesOthers)) {
					afterRight.push(other);
				} else if (pieces.length <= 1) {
					const [piece] = pieces;
					afterRight.push(...(piece ? transform(other, piece, known) : [other]));
					pieces = piece ? transform(piece, other, known) : [];
				} else {
					const [rebasedPieces, rebasedOther] = rebase(pieces, [other], known);
					pieces = rebasedPieces;
					afterRight.push(...rebasedOther);
				}
				known = namesAfter(known, other);
			}
			nextLeft.push(...pieces);
			pendingRight = afterRight;
			namesThere = namesAfter(namesThere, leftOp);
		}
		currentLeft = nextLeft;
		nextRight.push(...pendingRight);
		namesHere = namesAfter(namesHere, rightOp);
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
