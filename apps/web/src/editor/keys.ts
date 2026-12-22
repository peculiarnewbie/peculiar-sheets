import type { Controller } from "./controller";

const ARROWS: Record<string, readonly [dRow: number, dCol: number]> = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1],
};

/** Today or now, written the way people type it. */
export function describeNow(parts: "date" | "time" | "both", now = new Date()): string {
	const date = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
	const pad = (value: number) => String(value).padStart(2, "0");
	const half = now.getHours() < 12 ? "AM" : "PM";
	const time = `${now.getHours() % 12 || 12}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${half}`;
	return parts === "both" ? `${date} ${time}` : parts === "date" ? date : time;
}

/** Ctrl+; for the date, with Shift for the time, and with Shift and Alt for both. */
function momentKey(event: KeyboardEvent): string | undefined {
	if (!event.ctrlKey && !event.metaKey) return undefined;
	if (event.altKey) {
		// AltGr counts as Ctrl and Alt, but types a character on many keyboards.
		const isBoth = event.shiftKey && event.code === "Semicolon";
		return isBoth && !event.getModifierState("AltGraph") ? describeNow("both") : undefined;
	}
	if (event.key === ";") return describeNow("date");
	return event.key === ":" ? describeNow("time") : undefined;
}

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
	const { selectionStart, selectionEnd } = event.currentTarget;
	const moment = momentKey(event);
	if (moment) {
		event.preventDefault();
		c.insertText(moment, selectionStart, selectionEnd);
	} else if (isCommand(event) && ["d", "r"].includes(event.key.toLowerCase())) {
		// Reloading the page would lose what is being typed.
		event.preventDefault();
	} else if (event.key === "F4" && !event.altKey && !isCommand(event)) {
		event.preventDefault();
		c.cycleReference(selectionStart, selectionEnd);
	} else if (highlighted && (event.key === "Tab" || (event.key === "Enter" && suggestion.chosen))) {
		event.preventDefault();
		c.acceptSuggestion(highlighted);
	} else if (highlighted && arrow && arrow[0] !== 0) {
		event.preventDefault();
		suggestion.move(arrow[0]);
	} else if (event.key === "Enter" && (event.altKey || isCommand(event))) {
		event.preventDefault();
		if (isCommand(event) && c.commitToAll()) c.focusGrid();
		else c.insertText("\n", selectionStart, selectionEnd);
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
		const moment = momentKey(event);
		if (moment) c.insertText(moment);
		else if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === "KeyM") {
			c.startComment();
		} else if (arrow) c.move(arrow[0], arrow[1], { extend, jump });
		else if (jump) return command(c, event);
		else if (event.key === "Tab") c.advance(0, extend ? -1 : 1);
		else if (event.key === "Enter" || event.key === "F2") c.startEditing();
		else if (event.key === "Home") goTo(from.row, 1);
		else if (event.key === "End") {
			goTo(from.row, Math.max(1, c.session.book().used(c.sheet()).cols));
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
	const { anchor } = c.selection();
	const goTo = (row: number, col: number) =>
		event.shiftKey ? c.select(anchor, { row, col }) : c.select({ row, col });
	const align = (side: "left" | "center" | "right") => c.setStyle("alignment.horizontal", side);
	// Whoever may only look gets the browser's own shortcuts, such as reloading.
	const mayEdit = c.session.role() !== "viewer";
	if (event.key === "\\" || event.code === "Backslash") {
		c.clearFormatting();
		return true;
	}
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
			goTo(1, 1);
			return true;
		case "end": {
			const used = c.session.book().used(c.sheet());
			goTo(Math.max(1, used.rows), Math.max(1, used.cols));
			return true;
		}
		case "enter":
			c.repeatActive();
			return true;
		case "d":
			if (mayEdit) c.repeatFirst("row");
			return mayEdit;
		case "r":
			if (!mayEdit) return false;
			if (event.shiftKey) align("right");
			else c.repeatFirst("col");
			return true;
		case "e":
		case "l":
			if (!event.shiftKey) return false;
			align(event.key.toLowerCase() === "e" ? "center" : "left");
			return true;
		default:
			return false;
	}
}
