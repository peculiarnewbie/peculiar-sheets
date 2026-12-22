import { physicalRow, toNumber } from "../core/brands";
import type { RowMove } from "../core/history";
import {
	shiftFormulaByDelta,
	shiftFormulaReferencesForRowDelete,
	shiftFormulaReferencesForRowInsert,
} from "../formula/references";
import type { CellValue } from "../types";
import type { WorkbookStructuralOrigin } from "./types";

/** An origin that changes rows, as opposed to an undo or a redo. */
export type RowOperationOrigin = Extract<WorkbookStructuralOrigin, { sheetKey: string }>;

export function invertRowOperation(operation: RowOperationOrigin): RowOperationOrigin {
	switch (operation.type) {
		case "insertRows":
			return { ...operation, type: "deleteRows" };
		case "deleteRows":
			return { ...operation, type: "insertRows" };
		case "setRowOrder": {
			const indexOrder = [...operation.indexOrder];
			for (const [from, to] of operation.indexOrder.entries()) {
				indexOrder[toNumber(to)] = physicalRow(from);
			}
			return { ...operation, indexOrder };
		}
	}
}

function moveRow(operation: RowOperationOrigin, row: number): number | null {
	if (operation.type === "setRowOrder") {
		const target = operation.indexOrder[row];
		return target === undefined ? row : toNumber(target);
	}
	const at = toNumber(operation.atIndex);
	if (row < at) return row;
	if (operation.type === "insertRows") return row + operation.count;
	return row < at + operation.count ? null : row - operation.count;
}

/**
 * How a row operation on `changedSheet` moves the cells of `sheet`. Both are
 * formula names.
 */
export function createRowMove(
	operation: RowOperationOrigin,
	changedSheet: string,
	sheet: string,
): RowMove {
	const isChangedSheet = sheet === changedSheet;
	const scope = { changedSheet, formulaSheet: sheet };

	function moveReferences(formula: string, row: number): string {
		switch (operation.type) {
			case "insertRows":
				return shiftFormulaReferencesForRowInsert(
					formula,
					toNumber(operation.atIndex),
					operation.count,
					scope,
				);
			case "deleteRows":
				return shiftFormulaReferencesForRowDelete(
					formula,
					toNumber(operation.atIndex),
					operation.count,
					scope,
				);
			case "setRowOrder": {
				// Sorting moves a formula along with its row, and leaves other sheets alone.
				const target = isChangedSheet ? moveRow(operation, row) : row;
				return shiftFormulaByDelta(formula, (target ?? row) - row, 0);
			}
		}
	}

	return {
		row: (row) => (isChangedSheet ? moveRow(operation, row) : row),
		value: (value, row) => (typeof value === "string" ? moveReferences(value, row) : value),
	};
}

/** What a sheet held on both sides of a row operation when it was recorded. */
export interface RecordedSides {
	leaving: CellValue[][];
	entering: CellValue[][];
}

/** Compare what cells show, whatever empty cells pad the rows. */
export function hasSameContent(left: CellValue[][], right: CellValue[][]): boolean {
	return (
		left.length === right.length &&
		left.every((row, index) => {
			const other = right[index] ?? [];
			for (let col = 0; col < Math.max(row.length, other.length); col += 1) {
				if ((row[col] ?? null) !== (other[col] ?? null)) return false;
			}
			return true;
		})
	);
}

/**
 * Take a sheet to the other side of a row operation. Cells that still hold what
 * was recorded get their recorded counterpart, which also brings deleted rows
 * and references back. Anything else was edited since and moves along instead.
 */
export function moveSheet(
	current: CellValue[][],
	recorded: RecordedSides | null,
	operation: RowOperationOrigin,
	changedSheet: string,
	sheet: string,
): CellValue[][] {
	if (recorded && hasSameContent(current, recorded.leaving)) return recorded.entering;
	const move = createRowMove(operation, changedSheet, sheet);
	const isChangedSheet = sheet === changedSheet;

	if (!recorded) {
		// Nothing changed here at the time, so only newer references to the rows can move.
		if (isChangedSheet) return current;
		let didChange = false;
		const next = current.map((cells, row) =>
			cells.map((value) => {
				const moved = move.value(value, row);
				if (moved !== value) didChange = true;
				return moved;
			}),
		);
		return didChange ? next : current;
	}

	const { leaving, entering } = recorded;
	const next: CellValue[][] = [];
	for (const [row, cells] of current.entries()) {
		const target = move.row(row);
		if (target === null) continue;
		const before = leaving[row] ?? [];
		const after = entering[target] ?? [];
		next[target] = Array.from({ length: Math.max(cells.length, after.length) }, (_, col) => {
			const value = cells[col] ?? null;
			return value === (before[col] ?? null) ? (after[col] ?? null) : move.value(value, row);
		});
	}
	// Rows that come back have no current row. They may be the last ones.
	const rowCount =
		isChangedSheet && operation.type === "insertRows"
			? Math.max(next.length, toNumber(operation.atIndex) + operation.count)
			: next.length;
	return Array.from({ length: rowCount }, (_, row) => next[row] ?? [...(entering[row] ?? [])]);
}
