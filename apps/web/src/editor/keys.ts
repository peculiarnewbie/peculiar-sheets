import type { Controller } from "./controller";

const ARROWS: Record<string, readonly [dRow: number, dCol: number]> = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1],
};

const isCommand = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey;

/** Keys while a cell is being edited, in the cell or in the formula bar. */
export function editingKey(
	c: Controller,
	event: KeyboardEvent & { currentTarget: HTMLTextAreaElement },
	suggestion: { index: number; move: (step: number) => void; chosen: boolean },
): void {
	const names = c.suggestions();
	const highlighted = names[suggestion.index];
	const finish = (dRow: number, dCol: number) => {
		event.preventDefault();
		c.commit();
		c.advance(dRow, dCol);
		c.focusGrid();
	};
	const arrow = ARROWS[event.key];
	if (highlighted && (event.key === "Tab" || (event.key === "Enter" && suggestion.chosen))) {
		event.preventDefault();
		c.acceptSuggestion(highlighted);
	} else if (highlighted && arrow && arrow[0] !== 0) {
		event.preventDefault();
		suggestion.move(arrow[0]);
	} else if (event.key === "Enter" && (event.altKey || isCommand(event))) {
		event.preventDefault();
		const { selectionStart, selectionEnd, value } = event.currentTarget;
		c.setText(
			`${value.slice(0, selectionStart)}\n${value.slice(selectionEnd)}`,
			selectionStart + 1,
		);
	} else if (event.key === "Enter") finish(event.shiftKey ? -1 : 1, 0);
	else if (event.key === "Tab") finish(0, event.shiftKey ? -1 : 1);
	else if (event.key === "Escape") {
		event.preventDefault();
		c.cancel();
		c.focusGrid();
	} else if (event.key === "F2") {
		event.preventDefault();
		c.toggleMode();
	} else if (arrow && c.editing()?.mode === "enter" && !isCommand(event)) {
		if (c.isPointing()) {
			event.preventDefault();
			c.pointWithKeys(arrow[0], arrow[1], event.shiftKey);
		} else {
			event.preventDefault();
			c.commit();
			c.move(arrow[0], arrow[1]);
			c.focusGrid();
		}
	}
}

/** Keys while moving around the grid. */
export function gridKey(c: Controller, event: KeyboardEvent, pageRows: number): void {
	const chart = c.chartNow();
	if (chart && chartKey(c, event, chart.id)) {
		event.preventDefault();
		return;
	}
	const { anchor, focus } = c.selection();
	const extend = event.shiftKey;
	const jump = isCommand(event);
	const arrow = ARROWS[event.key];
	const goTo = (row: number, col: number) =>
		extend ? c.select(anchor, { row, col }) : c.select({ row, col });
	const from = extend ? focus : anchor;
	const run = (): boolean => {
		if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === "KeyM") c.startComment();
		else if (arrow) c.move(arrow[0], arrow[1], { extend, jump });
		else if (jump) return command(c, event);
		else if (event.key === "Tab") c.advance(0, extend ? -1 : 1);
		else if (event.key === "Enter" || event.key === "F2") c.startEditing();
		else if (event.key === "Home") goTo(from.row, 1);
		else if (event.key === "End") {
			goTo(from.row, Math.max(1, c.session.book().extent(c.sheet()).cols));
		} else if (event.key === "PageDown") goTo(from.row + pageRows, from.col);
		else if (event.key === "PageUp") goTo(from.row - pageRows, from.col);
		else if (event.key === "Delete" || event.key === "Backspace") c.clear();
		else if (event.key === "Escape") c.clearCopied();
		else if (event.key === " " && extend) c.selectLines("row", anchor.row, focus.row);
		else return false;
		return true;
	};
	if (run()) event.preventDefault();
}

/** Keys that mean something else while a chart is selected. */
function chartKey(c: Controller, event: KeyboardEvent, id: string): boolean {
	if (event.key === "Delete" || event.key === "Backspace") c.removeChart(c.sheetNow(), id);
	else if (event.key === "Escape") c.deselectChart();
	else if (event.key === "Enter") c.editChart(id);
	else return false;
	return true;
}

function command(c: Controller, event: KeyboardEvent): boolean {
	const toggle = (path: "font.b" | "font.i" | "font.u", on: boolean) =>
		c.setStyle(path, on ? "false" : "true");
	const { font } = c.activeStyle();
	switch (event.key.toLowerCase()) {
		case "z":
			if (event.shiftKey) c.session.redo();
			else c.session.undo();
			return true;
		case "y":
			c.session.redo();
			return true;
		case "b":
			toggle("font.b", font.b);
			return true;
		case "i":
			toggle("font.i", font.i);
			return true;
		case "u":
			toggle("font.u", font.u);
			return true;
		case "a":
			c.selectAll();
			return true;
		case " ":
			c.selectLines("col", c.selection().anchor.col, c.selection().focus.col);
			return true;
		case "home":
			c.select({ row: 1, col: 1 });
			return true;
		case "end": {
			const extent = c.session.book().extent(c.sheet());
			c.select({ row: Math.max(1, extent.rows), col: Math.max(1, extent.cols) });
			return true;
		}
		default:
			return false;
	}
}
