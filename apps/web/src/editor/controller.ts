import {
	type Area,
	type Axis,
	axisLimit,
	type BorderKind,
	type CellInput,
	type CellRef,
	type Chart,
	cellName,
	columnName,
	copyLine,
	createId,
	fillLine,
	filteredArea,
	type Message,
	namesBefore,
	type Op,
	offsetFormula,
	overlaps,
	rebase,
	type SheetId,
	type SheetInfo,
	type StylePath,
	sheetPrefix,
	sortedOrder,
	type Thread,
} from "@peculiarnewbie/sheet-core";
import { type Accessor, createEffect, createMemo, createSignal } from "solid-js";
import { createState } from "../state";
import {
	type CellBlock,
	type CopiedCells,
	copiedBlock,
	copyCells,
	MAX_COPY_CELLS,
	paintRows,
	pasteCells,
	textBlock,
	usedPart,
} from "./clipboard";
import { writeHtml } from "./copiedHtml";
import { fillEnd, spread } from "./fill";
import { columnTexts, hasHeader, tableAt, visibleParts } from "./filter";
import type { Match } from "./find";
import { expectsReference, functionPrefix, suggestFunctions } from "./functions";
import {
	AxisLayout,
	areaBetween,
	areaName,
	contains,
	coveredCells,
	includeMerges,
	type Rect,
	type Selection,
} from "./geometry";
import { readHtml } from "./pastedHtml";
import { type ColoredReference, colorReferences, referenceAt } from "./references";
import type { Session } from "./session";
import { isFrom, type PastedData, readCopied, writeCopied } from "./transfer";

const MIN_ROWS = 1_000;
const MIN_COLS = 26;
const FIT_ROWS = 5_000;
const MAX_SORT_CELLS = 500_000;
/** Matches the cell font in styles.css. */
const CELL_FONT = "Inter, system-ui, sans-serif";

export interface Editing {
	cell: CellRef;
	sheet: SheetId;
	text: string;
	caret: number;
	/** "enter" replaces the cell and lets arrow keys leave; "edit" moves the caret. */
	mode: "enter" | "edit";
	/** The part of `text` that pointing at cells keeps replacing. */
	pointing?: { start: number; end: number; area: Area; from: CellRef };
}

/** What is open next to the grid. */
export type Panel = { kind: "comments" } | { kind: "chart"; sheet: SheetId; chart: string };

export type Controller = ReturnType<typeof createController>;

const HOME: CellRef = { row: 1, col: 1 };
const single = (cell: CellRef): Selection => ({ anchor: cell, focus: cell });

/** Close brackets left open, as in "=SUM(A1:A3". */
function closeBrackets(text: string): string {
	if (!text.startsWith("=")) return text;
	let open = 0;
	let quoted = false;
	for (const char of text) {
		if (char === '"') quoted = !quoted;
		else if (!quoted && char === "(") open += 1;
		else if (!quoted && char === ")") open -= 1;
	}
	return quoted || open <= 0 ? text : text + ")".repeat(open);
}

/** What is selected, what is being typed, and every action a person can take. */
export function createController(session: Session) {
	const [chosenSheet, setChosenSheet] = createState<SheetId>(0);
	const [selection, setSelection] = createState<Selection>(single(HOME));
	const [editing, setEditing] = createState<Editing | undefined>(undefined);
	const [copied, setCopied] = createState<CopiedCells | undefined>(undefined);
	const [grown, setGrown] = createState({ rows: 0, cols: 0 });
	/** The cell a new comment is being written for. */
	const [composing, setComposing] = createState<{ sheet: SheetId; cell: CellRef } | undefined>(
		undefined,
	);
	/** The selected chart, which keys then act on instead of cells. */
	const [chosenChart, setChosenChart] = createState<string | undefined>(undefined);
	const [panel, setPanel] = createState<Panel | undefined>(undefined);
	/** Cells to highlight as search results. */
	const [found, setFound] = createState<readonly Match[]>([]);
	/** Bumped when the active cell should be scrolled into view. */
	const [reveal, setReveal] = createSignal(0);
	/** Where a run of Tab presses began; Enter returns to this column. */
	let tabColumn: number | undefined;
	let focusTarget: HTMLElement | undefined;
	const remembered = new Map<SheetId, Selection>();
	let sheetsBeforeAdding: Set<SheetId> | undefined;

	// ── What the document looks like now ───────────────────────────────────

	const sheets = createMemo<SheetInfo[]>(() => {
		session.version();
		return session.book().sheets();
	});
	function currentSheet(list: readonly SheetInfo[]): SheetId {
		const chosen = chosenSheet();
		return list.some((entry) => entry.id === chosen) ? chosen : (list[0]?.id ?? 0);
	}
	const sheet = createMemo(() => currentSheet(sheets()));
	/** For event handlers, which must not see a sheet that was just removed. */
	const sheetNow = () => currentSheet(session.book().sheets());

	/**
	 * Rows that the filter hides. Actions leave these rows alone: nobody should lose
	 * data they could not see.
	 */
	const hiddenNow = (): ReadonlySet<number> => {
		session.version();
		return session.book().hiddenRows(currentSheet(session.book().sheets()));
	};
	const filter = createMemo(() => {
		session.version();
		const id = currentSheet(session.book().sheets());
		const area = filteredArea(session.book(), id);
		const columns = session.book().extras(id).filter?.columns ?? [];
		return area && { area, columns, hidden: hiddenNow() };
	});

	function createLayout(axis: Axis): Accessor<AxisLayout> {
		return createMemo(() => {
			session.version();
			const book = session.book();
			const id = currentSheet(book.sheets());
			const used = book.used(id);
			const isRow = axis === "row";
			// Leave room for charts that somebody put past the last cell.
			const chartEnd = Math.max(
				0,
				...book.extras(id).charts.map(({ cell }) => cell[axis] + (isRow ? 50 : 10)),
			);
			const count = isRow
				? Math.max(MIN_ROWS, used.rows + 100, grown().rows, chartEnd)
				: Math.max(MIN_COLS, used.cols + 5, grown().cols, chartEnd);
			const hidden = isRow ? hiddenNow() : new Set();
			return new AxisLayout(Math.min(count, axisLimit(axis)), (at) =>
				hidden.has(at) ? 0 : book.size(id, axis, at),
			);
		});
	}
	const rows = createLayout("row");
	const cols = createLayout("col");
	const merges = createMemo<Area[]>(() => {
		session.version();
		return session.book().merges(currentSheet(session.book().sheets()));
	});
	const frozen = createMemo(() => {
		session.version();
		return session.book().frozen(currentSheet(session.book().sheets()));
	});
	const area = createMemo(() =>
		includeMerges(areaBetween(selection().anchor, selection().focus), merges()),
	);
	const areaNow = () =>
		includeMerges(
			areaBetween(selection().anchor, selection().focus),
			session.book().merges(sheetNow()),
		);
	const visibleAreas = createMemo(() => visibleParts(area(), filter()?.hidden ?? new Set()));
	const visibleNow = () => visibleParts(areaNow(), hiddenNow());
	const activeContent = createMemo(() => {
		session.version();
		const { row, col } = selection().anchor;
		return session.book().editText(sheet(), row, col);
	});
	const activeStyle = createMemo(() => {
		session.version();
		const { row, col } = selection().anchor;
		return session.book().style(sheet(), row, col);
	});
	const addressLabel = createMemo(() => {
		const { rows: height, cols: width, row, col } = area();
		const start = cellName({ row, col });
		if (
			merges().some(
				(merge) =>
					merge.row === row && merge.col === col && merge.rows === height && merge.cols === width,
			)
		) {
			return start;
		}
		return areaName(area());
	});

	// ── Selection ──────────────────────────────────────────────────────────

	const clamp = (cell: CellRef): CellRef => ({
		row: Math.min(Math.max(cell.row, 1), rows().count),
		col: Math.min(Math.max(cell.col, 1), cols().count),
	});

	function select(anchor: CellRef, focus: CellRef = anchor, options?: { reveal?: boolean }): void {
		tabColumn = undefined;
		setChosenChart(undefined);
		setSelection({ anchor: clamp(anchor), focus: clamp(focus) });
		session.setCursor(sheetNow(), areaNow());
		if (options?.reveal !== false) setReveal((value) => value + 1);
	}

	function setSheet(id: SheetId): void {
		if (id === sheetNow()) return;
		// While a formula waits for a reference, another sheet is a place to point at.
		if (!isPointing()) commit();
		remembered.set(sheetNow(), selection());
		setChosenChart(undefined);
		setChosenSheet(id);
		setGrown({ rows: 0, cols: 0 });
		const restored = remembered.get(id) ?? single(HOME);
		setSelection(restored);
		session.setCursor(id, areaBetween(restored.anchor, restored.focus));
		setReveal((value) => value + 1);
	}

	const isBlank = (cell: CellRef) => session.book().isEmpty(sheetNow(), cell.row, cell.col);

	/** Ctrl+arrow: the edge of this block of data, or the start of the next one. */
	function edgeFrom(cell: CellRef, dRow: number, dCol: number): CellRef {
		const used = session.book().used(sheetNow());
		const step = (from: CellRef) => ({ row: from.row + dRow, col: from.col + dCol });
		const inside = (at: CellRef) =>
			at.row >= 1 && at.col >= 1 && at.row <= used.rows && at.col <= used.cols;
		let next = step(cell);
		if (inside(next)) {
			const throughBlanks = isBlank(cell) || isBlank(next);
			while (inside(next)) {
				const after = step(next);
				if (throughBlanks ? !isBlank(next) : !inside(after) || isBlank(after)) return next;
				next = after;
			}
		}
		return {
			row: dRow === 0 ? cell.row : dRow < 0 ? 1 : rows().count,
			col: dCol === 0 ? cell.col : dCol < 0 ? 1 : cols().count,
		};
	}

	function move(
		dRow: number,
		dCol: number,
		options: { extend?: boolean; jump?: boolean } = {},
	): void {
		const { anchor, focus } = selection();
		const from = options.extend ? focus : anchor;
		const merge = options.extend
			? undefined
			: session
					.book()
					.merges(sheetNow())
					.find((entry) => contains(entry, from));
		const next = options.jump
			? edgeFrom(from, dRow, dCol)
			: {
					row: dRow > 0 && merge ? merge.row + merge.rows - 1 + dRow : from.row + dRow,
					col: dCol > 0 && merge ? merge.col + merge.cols - 1 + dCol : from.col + dCol,
				};
		// Pass over rows the filter hides.
		const hidden = hiddenNow();
		while (dRow !== 0 && hidden.has(next.row)) next.row += Math.sign(dRow);
		if (options.extend) select(anchor, next);
		else {
			const target = session
				.book()
				.merges(sheetNow())
				.find((entry) => contains(entry, next));
			select(target ? { row: target.row, col: target.col } : next);
		}
	}

	/** Where Enter and Tab go: Enter ends a run of Tabs below where the run began. */
	function advance(dRow: number, dCol: number): void {
		const column = dCol === 0 ? tabColumn : (tabColumn ?? selection().anchor.col);
		if (dRow !== 0 && column !== undefined) {
			select({ row: selection().anchor.row + dRow, col: column });
			return;
		}
		move(dRow, dCol);
		tabColumn = column;
	}

	function selectLines(axis: Axis, from: number, to: number): void {
		tabColumn = undefined;
		setChosenChart(undefined);
		const last = axis === "row" ? cols().count : rows().count;
		setSelection(
			axis === "row"
				? { anchor: { row: from, col: 1 }, focus: { row: to, col: last } }
				: { anchor: { row: 1, col: from }, focus: { row: last, col: to } },
		);
		session.setCursor(sheetNow(), areaNow());
	}

	function selectAll(): void {
		select(selection().anchor, selection().anchor, { reveal: false });
		setSelection({ anchor: HOME, focus: { row: rows().count, col: cols().count } });
	}

	/** Select cells by address, which may lie beyond the rows and columns shown so far. */
	function goTo(from: CellRef, to: CellRef): void {
		setGrown({
			rows: Math.min(axisLimit("row"), Math.max(grown().rows, from.row + 100, to.row + 100)),
			cols: Math.min(axisLimit("col"), Math.max(grown().cols, from.col + 5, to.col + 5)),
		});
		tabColumn = undefined;
		setChosenChart(undefined);
		const limit = ({ row, col }: CellRef): CellRef => ({
			row: Math.min(Math.max(row, 1), axisLimit("row")),
			col: Math.min(Math.max(col, 1), axisLimit("col")),
		});
		setSelection({ anchor: limit(from), focus: limit(to) });
		session.setCursor(sheetNow(), areaNow());
		setReveal((value) => value + 1);
	}

	/** Show more empty rows or columns when someone scrolls to the end. */
	function grow(axis: Axis): void {
		const next = { ...grown() };
		if (axis === "row") next.rows = Math.min(rows().count + 1_000, axisLimit("row"));
		else next.cols = Math.min(cols().count + 26, axisLimit("col"));
		setGrown(next);
	}

	// ── Typing ─────────────────────────────────────────────────────────────

	function startEditing(options: { text?: string; mode?: Editing["mode"] } = {}): void {
		if (session.role() === "viewer") {
			session.setNotice("You can view this spreadsheet but not edit it.");
			return;
		}
		setChosenChart(undefined);
		const { anchor } = selection();
		const text = options.text ?? session.book().editText(sheetNow(), anchor.row, anchor.col);
		setEditing({
			cell: anchor,
			sheet: sheetNow(),
			text,
			caret: text.length,
			mode: options.mode ?? "edit",
		});
	}

	function setText(text: string, caret: number): void {
		const current = editing();
		if (!current) return;
		if (text === current.text && caret === current.caret) return;
		const { pointing: _, ...rest } = current;
		setEditing({ ...rest, text, caret });
	}

	/** F2: switch between typing a new value and moving around in the text. */
	function toggleMode(): void {
		const current = editing();
		if (current) setEditing({ ...current, mode: current.mode === "edit" ? "enter" : "edit" });
	}

	/** What the formula being typed refers to. */
	const references = createMemo<ColoredReference[]>(() => {
		const current = editing();
		return current ? colorReferences(current.text, current.sheet, sheets()) : [];
	});
	/** The one the caret is at, which includes one just pointed at. */
	const currentReference = createMemo(() => {
		const current = editing();
		return current && referenceAt(references(), current.caret);
	});

	const suggestions = createMemo<string[]>(() => {
		const current = editing();
		return current ? suggestFunctions(functionPrefix(current.text, current.caret)) : [];
	});
	function acceptSuggestion(name: string): void {
		const current = editing();
		if (!current) return;
		const start = current.caret - functionPrefix(current.text, current.caret).length;
		const after = current.text.slice(current.caret);
		const inserted = after.startsWith("(") ? name : `${name}(`;
		setText(current.text.slice(0, start) + inserted + after, start + name.length + 1);
	}

	const isPointing = (): boolean => {
		const current = editing();
		return Boolean(current && (current.pointing || expectsReference(current.text, current.caret)));
	};

	/** Insert or replace the reference being pointed at. */
	function pointAt(from: CellRef, to: CellRef): void {
		const current = editing();
		if (!current) return;
		const start = current.pointing?.start ?? current.caret;
		const end = current.pointing?.end ?? current.caret;
		const target = areaBetween(clamp(from), clamp(to));
		const first = cellName(target);
		const last = cellName({ row: target.row + target.rows - 1, col: target.col + target.cols - 1 });
		const here = sheetNow();
		const name = session.book().sheetName(here) ?? "";
		const prefix = here === current.sheet ? "" : sheetPrefix(name);
		const reference = prefix + (first === last ? first : `${first}:${last}`);
		const caret = start + reference.length;
		setEditing({
			...current,
			text: current.text.slice(0, start) + reference + current.text.slice(end),
			caret,
			pointing: { start, end: caret, area: target, from },
		});
	}

	function pointWithKeys(dRow: number, dCol: number, extend: boolean): void {
		const current = editing();
		if (!current) return;
		const pointing = current.pointing;
		if (!pointing) {
			const next = { row: current.cell.row + dRow, col: current.cell.col + dCol };
			pointAt(next, next);
			return;
		}
		const { from, area: pointed } = pointing;
		const corner = {
			row: from.row === pointed.row ? pointed.row + pointed.rows - 1 : pointed.row,
			col: from.col === pointed.col ? pointed.col + pointed.cols - 1 : pointed.col,
		};
		const next = { row: corner.row + dRow, col: corner.col + dCol };
		pointAt(extend ? from : next, next);
	}

	function cancel(): void {
		const current = editing();
		setEditing(undefined);
		if (current && current.sheet !== sheetNow()) setSheet(current.sheet);
	}

	function commit(): void {
		const current = editing();
		if (!current) return;
		setEditing(undefined);
		const { row, col } = current.cell;
		const text = closeBrackets(current.text);
		if (session.book().sheetName(current.sheet) === undefined) return;
		if (text !== session.book().editText(current.sheet, row, col)) {
			session.edit([{ t: "input", sheet: current.sheet, cells: [[row, col, text]] }]);
		}
		if (current.sheet !== sheetNow()) setSheet(current.sheet);
	}

	/**
	 * Ctrl+Enter: type the same into every selected cell. False if there is only one. If they
	 * are too many, what was typed stays there to be used otherwise.
	 */
	function commitToAll(): boolean {
		const current = editing();
		if (!current || current.sheet !== sheetNow()) return false;
		const cells = selectedCells();
		if (!cells) return true;
		if (cells.length < 2) return false;
		setEditing(undefined);
		const { row, col } = current.cell;
		const text = closeBrackets(current.text);
		const typed = cells.map((cell): CellInput => {
			return [cell.row, cell.col, offsetFormula(text, cell.row - row, cell.col - col)];
		});
		session.edit([{ t: "input", sheet: current.sheet, cells: typed }]);
		return true;
	}

	/** F4: fix the reference at the caret, or let it move again. */
	function cycleReference(from: number, to: number): void {
		const current = editing();
		if (!current) return;
		const next = session.book().cycleReference(current.text, from, to);
		setText(next.text, next.to);
	}

	// Someone else's inserted or removed rows must not leave us typing into, or
	// having selected, a different cell than before.
	session.onRemoteEdit((ops) => {
		const names = namesBefore(session.book().sheetName, ops);
		const follow = (op: Op): Op | undefined => rebase([op], ops, names)[0][0];
		const active = editing();
		if (active) {
			const { row, col } = active.cell;
			const moved = follow({ t: "input", sheet: active.sheet, cells: [[row, col, active.text]] });
			const target = moved?.t === "input" ? moved.cells[0] : undefined;
			if (!target) {
				setEditing(undefined);
				session.setNotice("The cell you were editing was deleted by someone else.");
			} else if (target[0] !== row || target[1] !== col || target[2] !== active.text) {
				const { pointing: _, ...rest } = active;
				setEditing({ ...rest, cell: { row: target[0], col: target[1] }, text: target[2] });
			}
		}
		const id = sheetNow();
		const place = (cell: CellRef): CellRef => {
			const moved = follow({ t: "unmerge", sheet: id, area: { ...cell, rows: 1, cols: 1 } });
			return moved?.t === "unmerge" ? { row: moved.area.row, col: moved.area.col } : cell;
		};
		const target = composing();
		if (target?.sheet === id) setComposing({ sheet: id, cell: place(target.cell) });
		const { anchor, focus } = selection();
		const next = { anchor: place(anchor), focus: place(focus) };
		if (JSON.stringify(next) !== JSON.stringify({ anchor, focus })) setSelection(next);
		setCopied(undefined);
	});

	// ── Changing cells ─────────────────────────────────────────────────────

	/** Whether that many cells are too many to change at once, which is then said. */
	function isTooMuch(area: Area): boolean {
		if (area.rows * area.cols <= MAX_COPY_CELLS) return false;
		session.setNotice("That is too much to change at once. Select fewer cells.");
		return true;
	}

	/** The selected cells that can be written to. Undefined if they are too many. */
	function selectedCells(): CellRef[] | undefined {
		const target = areaNow();
		if (isTooMuch(target)) return undefined;
		const isCovered = coveredCells(target, session.book().merges(sheetNow()));
		return visibleNow().flatMap((part) =>
			Array.from({ length: part.rows * part.cols }, (_, index) => ({
				row: part.row + Math.floor(index / part.cols),
				col: part.col + (index % part.cols),
			})).filter((cell) => !isCovered(cell)),
		);
	}

	function clear(): void {
		const id = sheetNow();
		const cells = visibleNow().flatMap((part): CellInput[] => {
			const { row, col, rows: height, cols: width } = usedPart(session.book(), id, part);
			const found: CellInput[] = [];
			for (let r = row; r < row + height; r++) {
				for (let c = col; c < col + width; c++) {
					if (!isBlank({ row: r, col: c })) found.push([r, c, ""]);
				}
			}
			return found;
		});
		if (cells.length > 0) session.edit([{ t: "input", sheet: id, cells }]);
	}

	function setStyle(path: StylePath, value: string): void {
		const id = sheetNow();
		session.edit(visibleNow().map((part) => ({ t: "style", sheet: id, area: part, path, value })));
	}

	function setBorder(kind: BorderKind): void {
		const id = sheetNow();
		const color = "#000000";
		session.edit(visibleNow().map((part) => ({ t: "border", sheet: id, area: part, kind, color })));
	}

	function clearFormatting(): void {
		const target = areaNow();
		if (isTooMuch(target)) return;
		const id = sheetNow();
		const shown = visibleNow().flatMap((part) =>
			Array.from({ length: part.rows }, (_, index) => part.row + index),
		);
		const line = Array.from({ length: target.cols }, () => 0);
		const palette = [session.book().plainStyle(id)];
		const { row, col } = target;
		const grid = shown.map(() => line);
		session.edit(paintRows({ t: "paint", sheet: id, row, col, palette, grid }, shown));
	}

	/** Copy the selection, and return what goes on the clipboard. */
	function copy(cut: boolean): PastedData | undefined {
		// With a chart selected, copying the cells behind it would only confuse.
		if (chartNow() || (cut && session.role() === "viewer")) return undefined;
		const cells = copyCells(session.book(), sheetNow(), areaNow(), cut, hiddenNow());
		if (!cells) session.setNotice("That selection is too large to copy.");
		setCopied(cells);
		if (!cells) return undefined;
		const html = writeHtml(cells, session.book()) ?? "";
		return { text: cells.text, html, data: writeCopied(cells) };
	}

	/** The most that can be made of what another tab or app put on the clipboard. */
	function readPasted({ text, html, data }: PastedData, valuesOnly: boolean): CellBlock {
		if (data) {
			const read = readCopied(data, valuesOnly);
			if (read.isOk()) return read.value;
			console.warn("Pasting without the copied cells' own data:", read.error.message);
		}
		const table =
			html && !valuesOnly ? readHtml(html, session.book().plainStyle(sheetNow())) : undefined;
		return table ?? textBlock(text);
	}

	function paste(pasted: PastedData, valuesOnly: boolean): void {
		const known = copied();
		const own = known && isFrom(known, pasted) ? known : undefined;
		const block = own ? copiedBlock(own, valuesOnly) : readPasted(pasted, valuesOnly);
		// An image, for example, comes without any text.
		if (block.contents.length === 0) return;
		const cut = own?.cut ? own : undefined;
		const result = pasteCells(block, session.book(), sheetNow(), areaNow(), hiddenNow(), cut);
		if (!result) {
			session.setNotice("That is too much to paste at once.");
			return;
		}
		if (!session.edit(result.ops)) return;
		if (cut) setCopied(undefined);
		selectArea(result.area);
	}

	/** Select cells just written, which may lie beyond the rows and columns shown so far. */
	function selectArea({ row, col, rows: height, cols: width }: Area): void {
		tabColumn = undefined;
		setChosenChart(undefined);
		const last = { row: row + height - 1, col: col + width - 1 };
		setSelection({ anchor: { row, col }, focus: last });
		session.setCursor(sheetNow(), areaNow());
	}

	/** Continue the selected cells into `target`, which extends them along one axis. */
	function fill(target: Area): void {
		if (isTooMuch(target)) return;
		const ops = spread(session.book(), sheetNow(), areaNow(), target, hiddenNow(), fillLine);
		if (ops.length > 0 && session.edit(ops)) selectArea(target);
	}
	/** Double click on the fill handle: fill down as far as the table goes. */
	function fillTable(): void {
		const target = fillEnd(session.book(), sheetNow(), areaNow(), hiddenNow());
		if (target) fill(target);
	}

	/** Ctrl+D and Ctrl+R: the first selected row or column again in the others. */
	function repeatFirst(axis: Axis): void {
		const target = areaNow();
		if (isTooMuch(target)) return;
		const hidden = hiddenNow();
		const size = axis === "row" ? "rows" : "cols";
		// With nothing to repeat it in, the line before is meant.
		let first = target[size] === 1 ? target[axis] - 1 : target[axis];
		if (axis === "row") while (target.rows === 1 && hidden.has(first)) first -= 1;
		if (first < 1) return;
		const source = { ...target, [axis]: first, [size]: 1 };
		const whole = { ...target, [axis]: first, [size]: target[axis] + target[size] - first };
		const ops = spread(session.book(), sheetNow(), source, whole, hidden, copyLine);
		if (ops.length > 0) session.edit(ops);
	}

	/** Ctrl+Enter: the active cell again in all selected ones. */
	function repeatActive(): void {
		if ((selectedCells() ?? []).length < 2) return;
		const book = session.book();
		const id = sheetNow();
		const cell = { ...selection().anchor, rows: 1, cols: 1 };
		const cells = copyCells(book, id, cell, false, new Set());
		const result = cells && pasteCells(copiedBlock(cells, false), book, id, areaNow(), hiddenNow());
		if (result) session.edit(result.ops);
	}

	/** Write into the active cell, or at the caret if one is being edited. */
	function insertText(text: string, from?: number, to?: number): void {
		const current = editing();
		if (current) {
			const start = from ?? current.caret;
			const after = current.text.slice(to ?? start);
			setText(current.text.slice(0, start) + text + after, start + text.length);
			return;
		}
		const { row, col } = selection().anchor;
		session.edit([{ t: "input", sheet: sheetNow(), cells: [[row, col, text]] }]);
	}

	// ── Rows, columns and sheets ───────────────────────────────────────────

	function span(axis: Axis): { at: number; count: number } {
		const target = areaNow();
		return axis === "row"
			? { at: target.row, count: target.rows }
			: { at: target.col, count: target.cols };
	}
	function insert(axis: Axis, side: "before" | "after"): void {
		const { at, count } = span(axis);
		const position = side === "before" ? at : at + count;
		session.edit([{ t: "insert", sheet: sheetNow(), axis, at: position, count }]);
	}
	function remove(axis: Axis): void {
		const { at, count } = span(axis);
		const id = sheetNow();
		// Last part first, so that the others' positions still hold when they run.
		const parts = axis === "row" ? visibleNow().reverse() : [];
		const ops: Op[] =
			axis === "row"
				? parts.map((part) => ({ t: "remove", sheet: id, axis, at: part.row, count: part.rows }))
				: [{ t: "remove", sheet: id, axis, at, count }];
		if (session.edit(ops)) {
			select(
				axis === "row" ? { ...selection().anchor, row: at } : { ...selection().anchor, col: at },
			);
		}
	}
	function resize(axis: Axis, position: number, px: number): void {
		const { at, count } = span(axis);
		const whole =
			axis === "row" ? areaNow().cols === cols().count : areaNow().rows === rows().count;
		const includes = whole && position >= at && position < at + count;
		const [from, to] = includes ? [at, at + count - 1] : [position, position];
		session.edit([{ t: "size", sheet: sheetNow(), axis, from, to, px: Math.round(px) }]);
	}
	/** Fit a column to its longest text. */
	function fitSize(axis: Axis, at: number): void {
		const pen = document.createElement("canvas").getContext("2d");
		if (axis === "row" || !pen) return;
		const book = session.book();
		const id = sheetNow();
		let width = 0;
		for (let row = 1; row <= Math.min(book.used(id).rows, FIT_ROWS); row++) {
			const text = book.displayText(id, row, at);
			if (text === "") continue;
			const { font } = book.style(id, row, at);
			pen.font = `${font.b ? "700 " : ""}${Number(font.sz) || 12}px ${CELL_FONT}`;
			for (const line of text.split("\n")) width = Math.max(width, pen.measureText(line).width);
		}
		if (width > 0) resize("col", at, Math.min(600, Math.max(30, Math.ceil(width) + 10)));
	}
	function freeze(axis: Axis, count: number): void {
		session.edit([{ t: "freeze", sheet: sheetNow(), axis, count }]);
	}

	// ── Sorting and filtering ──────────────────────────────────────────────

	/** The table that sorting or filtering is about, and whether it starts with headings. */
	function table(): { area: Area; header: boolean } {
		const book = session.book();
		const id = sheetNow();
		const top = frozenNow().rows;
		const selected = areaNow();
		if (selected.rows >= rows().count) {
			// Whole columns: everything on the sheet stays together, below frozen rows.
			const { rows: height, cols: width } = book.used(id);
			const row = top < height ? top + 1 : 1;
			const all = { row, col: 1, rows: Math.max(1, height - row + 1), cols: Math.max(1, width) };
			return { area: all, header: row === 1 && hasHeader(book, id, all) };
		}
		const found = tableAt(book, id, selected, selection().anchor);
		const isBelow = found.row <= top && found.row + found.rows - 1 > top && selected.rows === 1;
		const area = isBelow
			? { ...found, row: top + 1, rows: found.row + found.rows - top - 1 }
			: found;
		return { area, header: !isBelow && hasHeader(book, id, area) };
	}
	const frozenNow = () => session.book().frozen(sheetNow());

	/** `keys` hold the sheet's columns, the most important first. */
	function sort(
		target: { area: Area; header: boolean },
		keys: readonly { col: number; descending: boolean }[],
	): void {
		const book = session.book();
		const id = sheetNow();
		const skip = target.header ? 1 : 0;
		const body = { ...target.area, row: target.area.row + skip, rows: target.area.rows - skip };
		if (body.rows < 2) {
			session.setNotice("There is nothing to sort here.");
			return;
		}
		if (body.rows * body.cols > MAX_SORT_CELLS) {
			session.setNotice("That is too much to sort at once.");
			return;
		}
		if (book.merges(id).some((merge) => overlaps(merge, body))) {
			session.setNotice("Cells here are merged, so rows can't be moved. Unmerge them first.");
			return;
		}
		const order = sortedOrder(
			keys.map(({ col, descending }) => ({
				values: book.values(id, { ...body, col, cols: 1 }).flat(),
				descending,
			})),
		);
		if (order.every((source, index) => source === index)) return;
		session.edit([{ t: "sort", sheet: id, area: body, order }]);
	}
	/** Sort the table around the selection by the active cell's column. */
	function quickSort(descending: boolean): void {
		const target = table();
		const { col } = selection().anchor;
		const { col: first, cols: width } = target.area;
		if (col < first || col >= first + width) session.setNotice("There is nothing to sort here.");
		else sort(target, [{ col, descending }]);
	}

	function toggleFilter(): void {
		const id = sheetNow();
		const book = session.book();
		if (book.extras(id).filter) {
			session.edit([{ t: "filter", sheet: id, filter: null }]);
			return;
		}
		const target = tableAt(book, id, areaNow(), selection().anchor);
		if (target.rows < 2) {
			session.setNotice("Select the cells to filter, or a cell inside a table.");
			return;
		}
		session.edit([{ t: "filter", sheet: id, filter: { area: target, columns: [] } }]);
	}
	/** Choose which texts in a filtered column to hide. */
	function filterColumn(col: number, hidden: string[]): void {
		const id = sheetNow();
		const current = session.book().extras(id).filter;
		if (!current) return;
		const others = current.columns.filter((column) => column.col !== col);
		const columns = hidden.length > 0 ? [...others, { col, hidden }] : others;
		session.edit([{ t: "filter", sheet: id, filter: { area: current.area, columns } }]);
	}
	/** Sort all rows of the filter, also those it hides. */
	function sortFiltered(col: number, descending: boolean): void {
		const area = filteredArea(session.book(), sheetNow());
		if (area) sort({ area, header: true }, [{ col, descending }]);
	}

	// ── Charts ─────────────────────────────────────────────────────────────

	const charts = createMemo(() => {
		session.version();
		return session.book().extras(currentSheet(session.book().sheets())).charts;
	});
	const chart = createMemo(() => charts().find(({ id }) => id === chosenChart()));
	const chartNow = () => {
		const chosen = chosenChart();
		return session
			.book()
			.extras(sheetNow())
			.charts.find(({ id }) => id === chosen);
	};
	/** What a chart of the selected cells, or of the table around them, would show. */
	function chartCells(): { area: Area; header: boolean; labels: boolean; dates: boolean } {
		const book = session.book();
		const id = sheetNow();
		const target = tableAt(book, id, areaNow(), selection().anchor);
		const header = hasHeader(book, id, target);
		const row = target.row + (header ? 1 : 0);
		const names = { ...target, row, rows: Math.min(20, target.rows - row + target.row), cols: 1 };
		const kinds = book
			.values(id, names)
			.flat()
			.map(({ kind }) => kind)
			.filter((kind) => kind !== "empty");
		const labels = target.cols > 1 && kinds.length > 0 && !kinds.includes("number");
		return {
			area: target,
			header,
			labels,
			dates: labels && kinds.every((kind) => kind === "date"),
		};
	}
	function insertChart(): void {
		const { area: target, header, labels, dates } = chartCells();
		const book = session.book();
		const id = sheetNow();
		const values = labels ? { ...target, col: target.col + 1, cols: target.cols - 1 } : target;
		if (
			!book
				.values(id, {
					...values,
					rows: Math.min(100, values.rows),
					cols: Math.min(20, values.cols),
				})
				.flat()
				.some(({ kind }) => kind === "number")
		) {
			session.setNotice("Select the cells to show in the chart, or a cell inside a table.");
			return;
		}
		const cell = { row: target.row, col: Math.min(target.col + target.cols, axisLimit("col")) };
		// Next to the table, and not exactly on top of the chart before it.
		const offset = 20 + 24 * charts().filter((other) => other.cell.col === cell.col).length;
		const added: Chart = {
			id: createId(),
			kind: dates || target.rows > 40 ? "line" : "column",
			title: "",
			stacked: false,
			area: target,
			header,
			labels,
			cell,
			dx: Math.min(offset, 10_000),
			dy: Math.min(offset - 10, 10_000),
			width: 520,
			height: 320,
		};
		if (!session.edit([{ t: "chart", sheet: id, chart: added }])) return;
		setChosenChart(added.id);
		editChart(added.id);
	}
	function changeChart(id: SheetId, chartId: string, change: Partial<Chart>): void {
		const current = session
			.book()
			.extras(id)
			.charts.find((entry) => entry.id === chartId);
		if (current) session.edit([{ t: "chart", sheet: id, chart: { ...current, ...change } }]);
	}
	function placeChart(chartId: string, { left, top, width, height }: Rect): void {
		const cell = { row: rows().at(top), col: cols().at(left) };
		const inside = (value: number) => Math.min(10_000, Math.max(0, Math.round(value)));
		changeChart(sheetNow(), chartId, {
			cell,
			dx: inside(left - cols().start(cell.col)),
			dy: inside(top - rows().start(cell.row)),
			width: Math.round(width),
			height: Math.round(height),
		});
	}
	const removeChart = (id: SheetId, chartId: string): boolean =>
		session.edit([{ t: "removeChart", sheet: id, id: chartId }]);
	function selectChart(chartId: string): void {
		commit();
		setChosenChart(chartId);
		// An open panel follows; the rest of the time charts stay out of the way.
		if (panel()?.kind === "chart") editChart(chartId);
	}
	function editChart(chartId: string): void {
		setPanel({ kind: "chart", sheet: sheetNow(), chart: chartId });
	}

	// ── Comments ───────────────────────────────────────────────────────────

	const threads = createMemo(() => {
		session.version();
		return session.book().extras(currentSheet(session.book().sheets())).threads;
	});
	const openThreadsAt = ({ row, col }: CellRef) =>
		threads().filter(({ cell, resolved }) => !resolved && cell?.row === row && cell.col === col);
	const signed = (text: string): Message => ({
		id: createId(),
		author: session.author,
		at: Date.now(),
		text,
	});
	function startComment(): void {
		if (session.role() === "viewer") {
			session.setNotice("You can view this spreadsheet but not comment on it.");
			return;
		}
		commit();
		const { anchor } = selection();
		select(anchor);
		setComposing({ sheet: sheetNow(), cell: anchor });
	}
	function comment(text: string): void {
		const target = composing();
		if (!target || text.trim() === "") return;
		const { sheet: id, cell } = target;
		const message = signed(text.trim());
		if (session.edit([{ t: "comment", sheet: id, thread: createId(), cell, message }])) {
			setComposing(undefined);
		}
	}
	const reply = (id: SheetId, thread: string, text: string): boolean =>
		text.trim() !== "" &&
		session.edit([{ t: "reply", sheet: id, thread, message: signed(text.trim()) }]);
	const resolve = (id: SheetId, thread: string, resolved: boolean): boolean =>
		session.edit([{ t: "resolve", sheet: id, thread, resolved }]);
	const removeThread = (id: SheetId, thread: string): boolean =>
		session.edit([{ t: "removeComment", sheet: id, thread }]);
	/** The server decides; this only keeps a button away that would not work. */
	const mayRemove = ({ messages }: Thread): boolean =>
		session.role() === "owner" ||
		(session.author.id !== undefined && messages[0]?.author.id === session.author.id);

	const selectionIsMerged = createMemo(() =>
		merges().some((merge) => contains(area(), { row: merge.row, col: merge.col })),
	);
	function toggleMerge(): void {
		const target = areaNow();
		const t = selectionIsMerged() ? "unmerge" : "merge";
		if (t === "merge" && target.rows * target.cols === 1) return;
		session.edit([{ t, sheet: sheetNow(), area: target }]);
	}

	function createSheet(op: { t: "addSheet" } | { t: "duplicateSheet"; sheet: SheetId }): void {
		sheetsBeforeAdding = new Set(
			session
				.book()
				.sheets()
				.map((entry) => entry.id),
		);
		session.request([op]);
	}
	createEffect(sheets, (list) => {
		const before = sheetsBeforeAdding;
		const added = before && list.find((entry) => !before.has(entry.id));
		if (!added) return;
		sheetsBeforeAdding = undefined;
		setSheet(added.id);
		focusTarget?.focus({ preventScroll: true });
	});

	return {
		session,
		sheets,
		sheet,
		setSheet,
		createSheet,
		rows,
		cols,
		merges,
		frozen,
		grow,
		selection,
		area,
		visibleAreas,
		filter,
		hiddenNow,
		sheetNow,
		found,
		setFound,
		table,
		sort,
		quickSort,
		toggleFilter,
		filterColumn,
		sortFiltered,
		charts,
		chart,
		chartNow,
		chartCells,
		insertChart,
		changeChart,
		placeChart,
		removeChart,
		selectChart,
		deselectChart: () => setChosenChart(undefined),
		editChart,
		panel,
		setPanel,
		threads,
		openThreadsAt,
		composing,
		startComment,
		stopComment: () => setComposing(undefined),
		comment,
		reply,
		resolve,
		removeThread,
		mayRemove,
		columnTexts: (col: number) => columnTexts(session.book(), sheetNow(), col),
		addressLabel,
		activeContent,
		activeStyle,
		select,
		move,
		advance,
		selectLines,
		goTo,
		selectAll,
		reveal,
		editing,
		startEditing,
		setText,
		toggleMode,
		references,
		currentReference,
		suggestions,
		acceptSuggestion,
		commit,
		commitToAll,
		cycleReference,
		cancel,
		isPointing,
		pointAt,
		pointWithKeys,
		clear,
		setStyle,
		setBorder,
		copied,
		clearCopied: () => setCopied(undefined),
		copy,
		paste,
		clearFormatting,
		fill,
		fillTable,
		repeatFirst,
		repeatActive,
		insertText,
		insert,
		remove,
		resize,
		fitSize,
		freeze,
		selectionIsMerged,
		toggleMerge,
		columnName,
		/** The element that receives typing while nothing is being edited. */
		setFocusTarget(element: HTMLElement): void {
			focusTarget = element;
		},
		focusGrid(): void {
			focusTarget?.focus({ preventScroll: true });
		},
	};
}
