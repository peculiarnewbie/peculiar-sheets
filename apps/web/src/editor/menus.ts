import type { Axis } from "@peculiarnewbie/sheet-core";
import type { MenuItem } from "../Menu";
import type { Controller } from "./controller";

const count = (amount: number, noun: string) => (amount === 1 ? noun : `${amount} ${noun}s`);

function hiding(c: Controller, axis: Axis, amount: number): MenuItem[] {
	const noun = axis === "row" ? "row" : "column";
	const hide = { label: `Hide ${count(amount, noun)}`, run: () => c.hide(axis) };
	const isHiding = c.hiddenRuns(axis).length > 0;
	return isHiding ? [hide, { label: `Unhide ${noun}s`, run: () => c.unhide(axis) }] : [hide];
}

/** What can be done with the selected cells, rows or columns. */
export function gridMenu(c: Controller, part: "cells" | "row" | "col" | "corner"): MenuItem[] {
	const readOnly = c.session.role() === "viewer";
	const { row, col, rows, cols } = c.area();
	const wholeRows = cols === c.cols().count;
	const wholeCols = rows === c.rows().count;
	const items: MenuItem[] = [];
	if (part !== "col" && !wholeCols) {
		items.push(
			{ label: `Insert ${count(rows, "row")} above`, run: () => c.insert("row", "before") },
			{ label: `Insert ${count(rows, "row")} below`, run: () => c.insert("row", "after") },
			{ label: `Delete ${count(rows, "row")}`, run: () => c.remove("row") },
			...hiding(c, "row", rows),
		);
	}
	if (part !== "row" && !wholeRows) {
		items.push(
			{
				label: `Insert ${count(cols, "column")} left`,
				separated: items.length > 0,
				run: () => c.insert("col", "before"),
			},
			{ label: `Insert ${count(cols, "column")} right`, run: () => c.insert("col", "after") },
			{ label: `Delete ${count(cols, "column")}`, run: () => c.remove("col") },
			...hiding(c, "col", cols),
		);
	}
	items.push(
		{ label: "Clear contents", separated: true, run: () => c.clear() },
		{ label: "Clear formatting", run: () => c.clearFormatting() },
	);
	if (part === "cells") {
		const isLinked = c.linkAt(c.selection().anchor) !== undefined;
		items.push(
			{ label: "Comment", run: c.startComment },
			{ label: isLinked ? "Edit link" : "Insert link", run: c.startLink },
		);
	}
	items.push({
		label: "Conditional formatting",
		run: () => c.setPanel({ kind: "rules" }),
	});
	if (part !== "row" && !wholeRows) {
		items.push(
			{ label: "Sort A → Z", run: () => c.quickSort(false) },
			{ label: "Sort Z → A", run: () => c.quickSort(true) },
		);
	}
	if (part !== "col" && !wholeCols) {
		items.push({
			label: `Freeze up to row ${row + rows - 1}`,
			run: () => c.freeze("row", row + rows - 1),
		});
	}
	if (part !== "row" && !wholeRows) {
		items.push({
			label: `Freeze up to column ${c.columnName(col + cols - 1)}`,
			run: () => c.freeze("col", col + cols - 1),
		});
	}
	return items.map((item) => ({ ...item, disabled: readOnly }));
}

export function chartMenu(c: Controller, id: string): MenuItem[] {
	return [
		{ label: "Edit chart", run: () => c.editChart(id) },
		{ label: "Delete chart", danger: true, run: () => c.removeChart(c.sheetNow(), id) },
	];
}

export function sortMenu(c: Controller, customSort: () => void): MenuItem[] {
	const column = c.columnName(c.selection().anchor.col);
	const isOn = c.filter() !== undefined;
	return [
		{ label: `Sort A → Z by column ${column}`, run: () => c.quickSort(false) },
		{ label: `Sort Z → A by column ${column}`, run: () => c.quickSort(true) },
		{ label: "Sort by several columns…", run: customSort },
		{ label: "Filter", checked: isOn, separated: true, run: c.toggleFilter },
	];
}

export function freezeMenu(c: Controller): MenuItem[] {
	const { row, col, rows, cols } = c.area();
	const frozen = c.frozen();
	return [
		{ label: "No frozen rows", checked: frozen.rows === 0, run: () => c.freeze("row", 0) },
		{ label: "1 row", checked: frozen.rows === 1, run: () => c.freeze("row", 1) },
		{ label: `Up to row ${row + rows - 1}`, run: () => c.freeze("row", row + rows - 1) },
		{
			label: "No frozen columns",
			separated: true,
			checked: frozen.cols === 0,
			run: () => c.freeze("col", 0),
		},
		{ label: "1 column", checked: frozen.cols === 1, run: () => c.freeze("col", 1) },
		{
			label: `Up to column ${c.columnName(col + cols - 1)}`,
			run: () => c.freeze("col", col + cols - 1),
		},
	];
}
