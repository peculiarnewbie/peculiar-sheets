import { describe, expect, it } from "bun:test";
import { physicalRow } from "../core/brands";
import { invertRowOperation, moveSheet, type RowOperationOrigin } from "./rowMove";

const insertAt = (atIndex: number, count = 1): RowOperationOrigin => ({
	type: "insertRows",
	sheetKey: "main",
	atIndex: physicalRow(atIndex),
	count,
});
const deleteAt = (atIndex: number, count = 1): RowOperationOrigin => ({
	...insertAt(atIndex, count),
	type: "deleteRows",
});
const reorder = (...indexOrder: number[]): RowOperationOrigin => ({
	type: "setRowOrder",
	sheetKey: "main",
	indexOrder: indexOrder.map(physicalRow),
});

describe("moveSheet", () => {
	it("restores what was recorded when nothing was edited since", () => {
		const entering = [[1, "=A2"], [2]];
		const leaving = [[1, "=#REF!"]];
		// Stores pad rows with empty cells, which is not an edit.
		const current = [[1, "=#REF!", null]];
		expect(moveSheet(current, { leaving, entering }, insertAt(1), "Main", "Main")).toBe(entering);
	});

	it("brings deleted rows and references back around newer edits", () => {
		const entering = [
			[1, "=A2"],
			[2, null],
			[3, null],
		];
		const leaving = [
			[1, "=#REF!"],
			[3, null],
		];
		const current = [
			[1, "=#REF!"],
			[3, "=A2+1"],
		];
		expect(moveSheet(current, { leaving, entering }, insertAt(1), "Main", "Main")).toEqual([
			[1, "=A2"],
			[2, null],
			[3, "=A3+1"],
		]);
	});

	it("brings back rows deleted from the end", () => {
		const recorded = { leaving: [["a"]], entering: [["a"], ["b"], ["c"]] };
		expect(moveSheet([["edited"]], recorded, insertAt(1, 2), "Main", "Main")).toEqual([
			["edited"],
			["b"],
			["c"],
		]);
	});

	it("keeps rows that were added after the change", () => {
		const recorded = { leaving: [["a"], [null], ["b"]], entering: [["a"], ["b"]] };
		const current = [["a"], [null], ["b"], ["=A3"]];
		expect(moveSheet(current, recorded, deleteAt(1), "Main", "Main")).toEqual([
			["a"],
			["b"],
			["=A2"],
		]);
	});

	it("moves newer references in sheets the change did not touch", () => {
		const current = [["=Main!A3", "=A3", "Main!A3"]];
		expect(moveSheet(current, null, deleteAt(0), "Main", "Other")).toEqual([
			["=Main!A2", "=A3", "Main!A3"],
		]);
		const unrelated = [["=Main!A1", 5]];
		expect(moveSheet(unrelated, null, deleteAt(3), "Main", "Other")).toBe(unrelated);
	});

	it("moves newer edits along when a sort is undone", () => {
		const sort = reorder(2, 0, 1);
		const undo = invertRowOperation(sort);
		expect(undo).toEqual(reorder(1, 2, 0));
		const entering = [["c"], ["a"], ["b"]];
		const leaving = [["a"], ["b"], ["c"]];
		const current = [
			["a", null],
			["b", null],
			["c", "=A3&1"],
		];
		expect(moveSheet(current, { leaving, entering }, undo, "Main", "Main")).toEqual([
			["c", "=A1&1"],
			["a", null],
			["b", null],
		]);
	});
});
