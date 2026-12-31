import { describe, expect, it } from "bun:test";
import type { CellValue, ColumnDef } from "../types";
import { physicalRow, rowId } from "./brands";
import { emptySelection } from "./selection";
import { createSheetStore, type SheetStore } from "./state";

const columns: ColumnDef[] = [{ id: "a", header: "A" }];
const rows = (count: number): CellValue[][] => Array.from({ length: count }, (_, row) => [row]);
const none = emptySelection();

/** Every current id resolves to its position, and every other known id to null. */
function expectIndexMatches(store: SheetStore, seen: Set<string>): void {
	const ids = store.rowIds();
	for (const id of ids) seen.add(id);
	for (const id of seen) {
		const position = ids.indexOf(rowId(id));
		expect(store.getPhysicalRowForRowId(rowId(id))).toBe(
			position < 0 ? null : physicalRow(position),
		);
	}
}

describe("getPhysicalRowForRowId", () => {
	it("follows insert, delete and reorder, and their undo and redo", () => {
		const store = createSheetStore(rows(6), columns);
		const seen = new Set<string>(["missing"]);
		expectIndexMatches(store, seen);

		store.insertRows(physicalRow(2), 2);
		store.pushRowOperation({ type: "insertRows", atIndex: 2, count: 2 }, none, none);
		expectIndexMatches(store, seen);

		const previousCells = store.copyCells();
		const removedData = store.deleteRows(physicalRow(0), 3);
		store.pushRowOperation(
			{ type: "deleteRows", atIndex: 0, count: 3, removedData, previousCells },
			none,
			none,
		);
		expectIndexMatches(store, seen);

		const oldOrder = [...store.rowIds()];
		const newOrder = [...oldOrder].reverse();
		store.reorderRows(newOrder);
		store.pushRowReorder({ columnId: "a", direction: "desc", oldOrder, newOrder }, none, none);
		expectIndexMatches(store, seen);

		for (const step of [store.undo, store.undo, store.undo, store.redo, store.redo, store.redo]) {
			expect(step()).not.toBeNull();
			expectIndexMatches(store, seen);
		}
	});

	it("follows adopted, restored, resized and reconciled rows, and a rollback", () => {
		const store = createSheetStore(rows(3), columns, ["x", "y", "z"].map(rowId));
		const seen = new Set<string>();
		expectIndexMatches(store, seen);

		store.adoptRowIds(["z", "new", "x"].map(rowId));
		expectIndexMatches(store, seen);
		store.restoreSnapshot(rows(2), ["y", "x"].map(rowId));
		expectIndexMatches(store, seen);
		store.resizeGrid(4, 1);
		expectIndexMatches(store, seen);
		store.reconcileFromHost(rows(3), columns, ["q", "x", "y"].map(rowId));
		expectIndexMatches(store, seen);

		store.insertRows(physicalRow(1), 1);
		store.pushRowOperation({ type: "insertRows", atIndex: 1, count: 1 }, none, none);
		const undone = store.beginUndo();
		expectIndexMatches(store, seen);
		undone?.rollback();
		expectIndexMatches(store, seen);
	});

	it("resolves duplicate ids to the first row", () => {
		const store = createSheetStore(rows(3), columns);
		store.restoreSnapshot(rows(3), ["a", "b", "a"].map(rowId));
		expect(store.getPhysicalRowForRowId(rowId("a"))).toBe(physicalRow(0));
	});
});
