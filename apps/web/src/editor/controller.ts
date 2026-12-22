import {
	type Area,
	type Axis,
	axisLimit,
	type BorderKind,
	type CellInput,
	type CellRef,
	cellName,
	columnName,
	fillLine,
	type Op,
	type SheetId,
	type SheetInfo,
	type StylePath,
	transform,
} from "@peculiarnewbie/sheet-core";
import { type Accessor, createEffect, createMemo, createSignal } from "solid-js";
import { createState } from "../state";
import { type CopiedCells, copyCells, pasteCells, usedPart } from "./clipboard";
import { expectsReference, functionPrefix, suggestFunctions } from "./functions";
import { AxisLayout, areaBetween, contains, includeMerges, type Selection } from "./geometry";
import type { Session } from "./session";

const MIN_ROWS = 1_000;
const MIN_COLS = 26;
const FIT_ROWS = 5_000;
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

	function createLayout(axis: Axis): Accessor<AxisLayout> {
		return createMemo(() => {
			session.version();
			const book = session.book();
			const id = currentSheet(book.sheets());
			const extent = book.extent(id);
			const count =
				axis === "row"
					? Math.max(MIN_ROWS, extent.rows + 100, grown().rows)
					: Math.max(MIN_COLS, extent.cols + 5, grown().cols);
			return new AxisLayout(Math.min(count, axisLimit(axis)), (at) => book.size(id, axis, at));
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
	const activeContent = createMemo(() => {
		session.version();
		const { row, col } = selection().anchor;
		return session.book().content(sheet(), row, col);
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
		return height * width === 1
			? start
			: `${start}:${cellName({ row: row + height - 1, col: col + width - 1 })}`;
	});

	// ── Selection ──────────────────────────────────────────────────────────

	const clamp = (cell: CellRef): CellRef => ({
		row: Math.min(Math.max(cell.row, 1), rows().count),
		col: Math.min(Math.max(cell.col, 1), cols().count),
	});

	function select(anchor: CellRef, focus: CellRef = anchor, options?: { reveal?: boolean }): void {
		tabColumn = undefined;
		setSelection({ anchor: clamp(anchor), focus: clamp(focus) });
		session.setCursor(sheetNow(), areaNow());
		if (options?.reveal !== false) setReveal((value) => value + 1);
	}

	function setSheet(id: SheetId): void {
		if (id === sheetNow()) return;
		// While a formula waits for a reference, another sheet is a place to point at.
		if (!isPointing()) commit();
		remembered.set(sheetNow(), selection());
		setChosenSheet(id);
		setGrown({ rows: 0, cols: 0 });
		const restored = remembered.get(id) ?? single(HOME);
		setSelection(restored);
		session.setCursor(id, areaBetween(restored.anchor, restored.focus));
		setReveal((value) => value + 1);
	}

	const isBlank = (cell: CellRef) => session.book().content(sheetNow(), cell.row, cell.col) === "";

	/** Ctrl+arrow: the edge of this block of data, or the start of the next one. */
	function edgeFrom(cell: CellRef, dRow: number, dCol: number): CellRef {
		const extent = session.book().extent(sheetNow());
		const step = (from: CellRef) => ({ row: from.row + dRow, col: from.col + dCol });
		const inside = (at: CellRef) =>
			at.row >= 1 && at.col >= 1 && at.row <= extent.rows && at.col <= extent.cols;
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
		const { anchor } = selection();
		const text = options.text ?? session.book().content(sheetNow(), anchor.row, anchor.col);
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
		const prefix =
			here === current.sheet
				? ""
				: `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replaceAll("'", "''")}'`}!`;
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
		if (text !== session.book().content(current.sheet, row, col)) {
			session.edit([{ t: "input", sheet: current.sheet, cells: [[row, col, text]] }]);
		}
		if (current.sheet !== sheetNow()) setSheet(current.sheet);
	}

	// Someone else's inserted or removed rows must not leave us typing into, or
	// having selected, a different cell than before.
	session.onRemoteEdit((ops) => {
		const names = session.book().sheetName;
		const follow = (op: Op): Op | undefined =>
			ops.reduce<Op | undefined>(
				(current, against) => current && transform(current, against, names)[0],
				op,
			);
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
		const { anchor, focus } = selection();
		const next = { anchor: place(anchor), focus: place(focus) };
		if (JSON.stringify(next) !== JSON.stringify({ anchor, focus })) setSelection(next);
		setCopied(undefined);
	});

	// ── Changing cells ─────────────────────────────────────────────────────

	function clear(): void {
		const id = sheetNow();
		const target = usedPart(session.book(), id, areaNow());
		const cells: CellInput[] = [];
		for (let row = target.row; row < target.row + target.rows; row++) {
			for (let col = target.col; col < target.col + target.cols; col++) {
				if (!isBlank({ row, col })) cells.push([row, col, ""]);
			}
		}
		if (cells.length > 0) session.edit([{ t: "input", sheet: id, cells }]);
	}

	function setStyle(path: StylePath, value: string): void {
		session.edit([{ t: "style", sheet: sheetNow(), area: areaNow(), path, value }]);
	}

	function setBorder(kind: BorderKind): void {
		const color = "#000000";
		session.edit([{ t: "border", sheet: sheetNow(), area: areaNow(), kind, color }]);
	}

	function copy(cut: boolean): string | undefined {
		if (cut && session.role() === "viewer") return undefined;
		const cells = copyCells(session.book(), sheetNow(), areaNow(), cut);
		if (!cells) session.setNotice("That selection is too large to copy.");
		setCopied(cells);
		return cells?.text;
	}

	function paste(text: string): void {
		const id = sheetNow();
		const result = pasteCells(text, copied(), id, areaNow());
		if (!result) return;
		if (!session.edit(result.ops)) return;
		if (copied()?.cut) setCopied(undefined);
		const { row, col, rows: height, cols: width } = result.area;
		select({ row, col }, { row: row + height - 1, col: col + width - 1 }, { reveal: false });
	}

	/** Continue the selected cells into `target`, which extends them along one axis. */
	function fill(target: Area): void {
		const id = sheetNow();
		const source = areaNow();
		const vertical = target.cols === source.cols && target.col === source.col;
		const axis: Axis = vertical ? "row" : "col";
		const sourceLength = vertical ? source.rows : source.cols;
		const count = (vertical ? target.rows : target.cols) - sourceLength;
		if (count <= 0) return;
		const backwards = vertical ? target.row < source.row : target.col < source.col;
		const book = session.book();
		const cells: CellInput[] = [];
		const width = vertical ? source.cols : source.rows;
		for (let line = 0; line < width; line++) {
			const at = (offset: number): CellRef =>
				vertical
					? { row: source.row + offset, col: source.col + line }
					: { row: source.row + line, col: source.col + offset };
			const contents = Array.from({ length: sourceLength }, (_, offset) => {
				const { row, col } = at(offset);
				return book.content(id, row, col);
			});
			fillLine(contents, count, backwards ? -1 : 1, axis).forEach((text, offset) => {
				const { row, col } = at(backwards ? -1 - offset : sourceLength + offset);
				cells.push([row, col, text]);
			});
		}
		const paint = book.capturePaint(id, source);
		const wrap = (value: number, length: number) => ((value % length) + length) % length;
		const grid = Array.from({ length: target.rows }, (_, r) =>
			Array.from({ length: target.cols }, (_, c) => {
				const row = paint.grid[wrap(target.row + r - source.row, source.rows)];
				return row?.[wrap(target.col + c - source.col, source.cols)] ?? 0;
			}),
		);
		const done = session.edit([
			{ ...paint, row: target.row, col: target.col, grid },
			{ t: "input", sheet: id, cells },
		]);
		if (done) {
			const { row, col, rows: height, cols: across } = target;
			select({ row, col }, { row: row + height - 1, col: col + across - 1 }, { reveal: false });
		}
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
		if (session.edit([{ t: "remove", sheet: sheetNow(), axis, at, count }])) {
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
		for (let row = 1; row <= Math.min(book.extent(id).rows, FIT_ROWS); row++) {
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
		suggestions,
		acceptSuggestion,
		commit,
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
		fill,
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
