import {
	type Area,
	type Axis,
	areaBetween,
	areaName,
	axisLimit,
	type BorderKind,
	type CellInput,
	type CellRef,
	type Chart,
	canonicalFormula,
	cellName,
	columnName,
	copyLine,
	createId,
	type DefinedName,
	fillLine,
	filteredArea,
	includeMerges,
	isFormula,
	type Link,
	localInput,
	localizeFormula,
	type Message,
	namesBefore,
	type Op,
	offsetFormula,
	overlaps,
	parseArea,
	type Rule,
	type RuleInput,
	readLink,
	rebase,
	runsOf,
	type SheetId,
	type SheetInfo,
	type StylePath,
	safeTarget,
	sheetPrefix,
	sortedOrder,
	type Thread,
} from "@peculiarnewbie/sheet-core";
import { type Accessor, createEffect, createMemo, createSignal } from "solid-js";
import { createState } from "../state";
import {
	type CellBlock,
	type CopiedCells,
	changedLinks,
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
import { expectsReference, functionPrefix, type Suggestion, suggest } from "./functions";
import { AxisLayout, contains, coveredCells, type Rect, type Selection } from "./geometry";
import {
	findName,
	fixedReference,
	isForPeople,
	namedPlace,
	readPlace,
	type SheetArea,
	shortName,
} from "./names";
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
	/** Typed over whatever was in the cell, rather than changing it. */
	isNew?: boolean;
	/** The part of `text` that pointing at cells keeps replacing. */
	pointing?: { start: number; end: number; area: Area; from: CellRef };
}

/** What is open next to the grid. */
export type Panel =
	| { kind: "comments" }
	| { kind: "names" }
	| { kind: "rules" }
	| { kind: "scripts" }
	| { kind: "chart"; sheet: SheetId; chart: string };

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
	/** The cell a link is being written for. */
	const [linking, setLinking] = createState<{ sheet: SheetId; cell: CellRef } | undefined>(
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
	/** How this document writes numbers and dates. */
	const locale = createMemo(() => {
		session.version();
		return session.book().locale;
	});
	const names = createMemo<DefinedName[]>(() => {
		session.version();
		return session.book().names().filter(isForPeople);
	});
	const namesNow = () => session.book().names().filter(isForPeople);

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
	/** The same, but whole columns and rows however many of them the grid shows. */
	const wholeLines = ({ row, col, rows: height, cols: width }: Area): Area => ({
		row,
		col,
		rows: row === 1 && height >= rows().count ? axisLimit("row") : height,
		cols: col === 1 && width >= cols().count ? axisLimit("col") : width,
	});
	/** The name that the selected cells have. */
	const selectedName = createMemo(() => {
		const id = sheet();
		const selected = shortName(wholeLines(area()));
		return names().find((known) => {
			const place = namedPlace(known, sheets());
			return place?.sheet === id && shortName(place.area) === selected;
		})?.name;
	});

	// ── Selection ──────────────────────────────────────────────────────────

	const clamp = (cell: CellRef): CellRef => ({
		row: Math.min(Math.max(cell.row, 1), rows().count),
		col: Math.min(Math.max(cell.col, 1), cols().count),
	});

	/** Ends what belongs to the cells selected so far. */
	function leave(): void {
		tabColumn = undefined;
		setChosenChart(undefined);
		setLinking(undefined);
	}

	/** Whichever part of a merged cell is meant, its first cell is the one that holds it. */
	function wholeCells({ anchor, focus }: Selection): Selection {
		const merge = session
			.book()
			.merges(sheetNow())
			.find((entry) => contains(entry, anchor));
		if (!merge) return { anchor, focus };
		const first = { row: merge.row, col: merge.col };
		return { anchor: first, focus: contains(merge, focus) ? first : focus };
	}

	function select(anchor: CellRef, focus: CellRef = anchor, options?: { reveal?: boolean }): void {
		leave();
		setSelection(wholeCells({ anchor: clamp(anchor), focus: clamp(focus) }));
		session.setCursor(sheetNow(), areaNow());
		if (options?.reveal !== false) setReveal((value) => value + 1);
	}

	function setSheet(id: SheetId): void {
		if (id === sheetNow()) return;
		// While a formula waits for a reference, another sheet is a place to point at.
		if (!isPointing()) commit();
		remembered.set(sheetNow(), selection());
		leave();
		setChosenSheet(id);
		setGrown({ rows: 0, cols: 0 });
		const restored = remembered.get(id) ?? single(HOME);
		setSelection(restored);
		session.setCursor(id, areaBetween(restored.anchor, restored.focus));
		setReveal((value) => value + 1);
	}

	const isBlank = (cell: CellRef) => session.book().isEmpty(sheetNow(), cell.row, cell.col);

	/** The first row or column on screen from this one on. */
	function onScreen(axis: Axis, from: number, step: number): number | undefined {
		const id = sheetNow();
		const filtered = axis === "row" ? hiddenNow() : undefined;
		const last = (axis === "row" ? rows() : cols()).count;
		for (let at = from; at >= 1 && at <= last; at += Math.sign(step)) {
			if (!filtered?.has(at) && !session.book().isHidden(id, axis, at)) return at;
		}
		return undefined;
	}
	/** The same, or else the last one before it. */
	const nearest = (axis: Axis, at: number, step: number): number =>
		onScreen(axis, at, step) ?? onScreen(axis, at, -step) ?? at;

	/** Select a cell, or one that is on screen instead. `step` is where to look for it first. */
	function visit(cell: CellRef, step: 1 | -1, extend: boolean): void {
		const { row, col } = clamp(cell);
		const target = { row: nearest("row", row, step), col: nearest("col", col, step) };
		if (extend) select(selection().anchor, target);
		else select(target);
	}

	/** Ctrl+arrow: the edge of this block of data, or the start of the next one. */
	function edgeFrom(cell: CellRef, dRow: number, dCol: number): CellRef {
		const used = session.book().used(sheetNow());
		const [axis, by] = dRow !== 0 ? (["row", dRow] as const) : (["col", dCol] as const);
		const step = (from: CellRef) => ({ ...from, [axis]: onScreen(axis, from[axis] + by, by) ?? 0 });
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
		// Pass over what is hidden, and stay if there is nothing else.
		const isInside = ({ row, col }: CellRef) =>
			row >= 1 && col >= 1 && row <= rows().count && col <= cols().count;
		if (!isInside(next)) Object.assign(next, from);
		else if (dRow !== 0) next.row = nearest("row", next.row, dRow);
		else next.col = nearest("col", next.col, dCol);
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
			const { row } = selection().anchor;
			select({ row: onScreen("row", row + dRow, dRow) ?? row, col: column });
			return;
		}
		move(dRow, dCol);
		tabColumn = column;
	}

	function selectLines(axis: Axis, from: number, to: number): void {
		leave();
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
		leave();
		const limit = ({ row, col }: CellRef): CellRef => ({
			row: Math.min(Math.max(row, 1), axisLimit("row")),
			col: Math.min(Math.max(col, 1), axisLimit("col")),
		});
		setSelection(wholeCells({ anchor: limit(from), focus: limit(to) }));
		session.setCursor(sheetNow(), areaNow());
		setReveal((value) => value + 1);
	}

	/** Select cells that may be on another sheet, or whole columns or rows. */
	function goToPlace({ sheet: id, area: target }: SheetArea): void {
		const { row, col, rows: height, cols: width } = target;
		const last = { row: row + height - 1, col: col + width - 1 };
		setSheet(id);
		if (height === axisLimit("row")) selectLines("col", col, last.col);
		else if (width === axisLimit("col")) selectLines("row", row, last.row);
		else goTo({ row, col }, last);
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
			...(options.text === undefined ? {} : { isNew: true }),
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
		return current ? colorReferences(current.text, current.sheet, sheets(), names()) : [];
	});
	/** The one the caret is at, which includes one just pointed at. */
	const currentReference = createMemo(() => {
		const current = editing();
		return current && referenceAt(references(), current.caret);
	});

	const suggestions = createMemo<Suggestion[]>(() => {
		const current = editing();
		if (!current) return [];
		const usable = names()
			.filter(({ scope }) => scope === undefined || scope === current.sheet)
			.map(({ name }) => name);
		return suggest(functionPrefix(current.text, current.caret), usable);
	});
	function acceptSuggestion({ text, kind }: Suggestion): void {
		const current = editing();
		if (!current) return;
		const start = current.caret - functionPrefix(current.text, current.caret).length;
		const after = current.text.slice(current.caret);
		const inserted = kind === "name" || after.startsWith("(") ? text : `${text}(`;
		const caret = start + text.length + (kind === "name" ? 0 : 1);
		setText(current.text.slice(0, start) + inserted + after, caret);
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

	/** Operations that type into cells. A new text has nothing to do with a link that was there. */
	function typed(id: SheetId, cells: CellInput[], isNew = false): Op[] {
		const [first] = cells;
		if (!first) return [];
		const area = isNew && {
			row: Math.min(...cells.map(([row]) => row)),
			col: Math.min(...cells.map(([, col]) => col)),
		};
		const links = area
			? changedLinks(
					session.book(),
					id,
					{
						...area,
						rows: Math.max(...cells.map(([row]) => row)) - area.row + 1,
						cols: Math.max(...cells.map(([, col]) => col)) - area.col + 1,
					},
					cells,
					false,
					() => undefined,
				)
			: [];
		return [
			{ t: "input", sheet: id, cells },
			...(links.length > 0 ? [{ t: "link" as const, sheet: id, cells: links }] : []),
		];
	}

	function commit(): void {
		const current = editing();
		if (!current) return;
		setEditing(undefined);
		const { row, col } = current.cell;
		const text = closeBrackets(current.text);
		if (session.book().sheetName(current.sheet) === undefined) return;
		if (text !== session.book().editText(current.sheet, row, col)) {
			const cell = localInput(row, col, text, session.book().locale);
			session.edit(typed(current.sheet, [cell], current.isNew));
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
		const { locale } = session.book();
		const [, , text, ...format] = localInput(row, col, closeBrackets(current.text), locale);
		const inputs = cells.map((cell): CellInput => {
			const moved = offsetFormula(text, cell.row - row, cell.col - col);
			return [cell.row, cell.col, moved, ...format];
		});
		session.edit(typed(current.sheet, inputs, current.isNew));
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
			const { locale } = session.book();
			const text = canonicalFormula(active.text, locale);
			const moved = follow({ t: "input", sheet: active.sheet, cells: [[row, col, text]] });
			const target = moved?.t === "input" ? moved.cells[0] : undefined;
			if (!target) {
				setEditing(undefined);
				session.setNotice("The cell you were editing was deleted by someone else.");
			} else if (target[0] !== row || target[1] !== col || target[2] !== text) {
				const { pointing: _, ...rest } = active;
				const next = target[2] === text ? active.text : localizeFormula(target[2], locale);
				setEditing({ ...rest, cell: { row: target[0], col: target[1] }, text: next });
			}
		}
		const id = sheetNow();
		const place = (cell: CellRef): CellRef => {
			const moved = follow({ t: "unmerge", sheet: id, area: { ...cell, rows: 1, cols: 1 } });
			return moved?.t === "unmerge" ? { row: moved.area.row, col: moved.area.col } : cell;
		};
		const target = composing();
		if (target?.sheet === id) setComposing({ sheet: id, cell: place(target.cell) });
		const linked = linking();
		if (linked?.sheet === id) setLinking({ sheet: id, cell: place(linked.cell) });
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
			html && !valuesOnly
				? readHtml(html, session.book().plainStyle(sheetNow()), session.book().locale)
				: undefined;
		return table ?? textBlock(text, session.book().locale);
	}

	function paste(pasted: PastedData, valuesOnly: boolean): void {
		const known = copied();
		const own = known && isFrom(known, pasted) ? known : undefined;
		const block = own ? copiedBlock(own, valuesOnly) : readPasted(pasted, valuesOnly);
		// An image, for example, comes without any text.
		if (block.contents.length === 0) return;
		const result = pasteCells(block, session.book(), sheetNow(), areaNow(), hiddenNow(), own);
		if (!result) {
			session.setNotice("That is too much to paste at once.");
			return;
		}
		if (!session.edit(result.ops)) return;
		if (own?.cut) setCopied(undefined);
		selectArea(result.area);
	}

	/** Select cells just written, which may lie beyond the rows and columns shown so far. */
	function selectArea({ row, col, rows: height, cols: width }: Area): void {
		leave();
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
		if (!cells) return;
		const block = copiedBlock(cells, false);
		const result = pasteCells(block, book, id, areaNow(), hiddenNow(), cells);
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
		const cells = [localInput(row, col, text, session.book().locale)];
		session.edit([{ t: "input", sheet: sheetNow(), cells }]);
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
			const { font } = book.shownStyle(id, row, at);
			pen.font = `${font.b ? "700 " : ""}${Number(font.sz) || 12}px ${CELL_FONT}`;
			for (const line of text.split("\n")) width = Math.max(width, pen.measureText(line).width);
		}
		if (width > 0) resize("col", at, Math.min(600, Math.max(30, Math.ceil(width) + 10)));
	}
	/** The selected rows or columns that somebody hid, in runs. */
	function hiddenRuns(axis: Axis): { from: number; to: number }[] {
		const { at, count } = span(axis);
		const id = sheetNow();
		const hidden = Array.from({ length: count }, (_, index) => at + index).filter((position) =>
			session.book().isHidden(id, axis, position),
		);
		return runsOf(hidden).map((run) => ({ from: run.at, to: run.at + run.length - 1 }));
	}
	function hide(axis: Axis): void {
		const { at, count } = span(axis);
		const next = onScreen(axis, at + count, 1) ?? onScreen(axis, at - 1, -1);
		if (next === undefined) {
			session.setNotice(`At least one ${axis === "row" ? "row" : "column"} has to stay visible.`);
			return;
		}
		const to = at + count - 1;
		if (!session.edit([{ t: "hide", sheet: sheetNow(), axis, from: at, to, hidden: true }])) return;
		select({ ...selection().anchor, [axis]: next });
	}
	/** Show the hidden rows or columns among the selected ones, or just these. */
	function unhide(axis: Axis, runs = hiddenRuns(axis)): void {
		const id = sheetNow();
		session.edit(runs.map((run) => ({ t: "hide", sheet: id, axis, ...run, hidden: false })));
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

	// ── Links ──────────────────────────────────────────────────────────────

	const linkAt = ({ row, col }: CellRef): Link | undefined => {
		session.version();
		return session.book().link(sheet(), row, col);
	};
	/** Whether the link belongs to the cell, and not to a formula that makes it. */
	const isOwnLink = ({ row, col }: CellRef): boolean =>
		session.book().links(sheetNow(), { row, col, rows: 1, cols: 1 }).length > 0;
	function startLink(): void {
		if (session.role() === "viewer") {
			session.setNotice("You can view this spreadsheet but not edit it.");
			return;
		}
		commit();
		const { anchor } = selection();
		select(anchor);
		setLinking({ sheet: sheetNow(), cell: anchor });
	}
	/** Links the cell to an address, and says what is wrong with it otherwise. */
	function saveLink(address: string, text: string | undefined): string | undefined {
		const target = linking();
		if (!target) return undefined;
		const { sheet: id, cell } = target;
		const book = session.book();
		const known = findName(namesNow(), address.trim(), id);
		const place = known && namedPlace(known, book.sheets());
		const link: Link | undefined =
			known && place ? { type: "Internal", location: known.formula } : readLink(address);
		if (!link) return "Write a web address, an email address or cells such as Sheet2!B4.";
		if (link.type === "Internal" && !readPlace(link.location, id, book.sheets())) {
			return "There is no sheet of that name.";
		}
		const { row, col } = cell;
		const written = text?.trim() === "" ? address.trim() : text;
		const isSame = written === undefined || written === book.editText(id, row, col);
		const isSaved = session.edit([
			...(isSame ? [] : typed(id, [localInput(row, col, written, book.locale)])),
			{ t: "link", sheet: id, cells: [[row, col, link]] },
		]);
		if (isSaved) setLinking(undefined);
		return undefined;
	}
	function removeLink({ row, col }: CellRef): void {
		session.edit([{ t: "link", sheet: sheetNow(), cells: [[row, col, null]] }]);
	}
	/** Goes to the place in this document that a link leads to. */
	function followLink(location: string): void {
		const place = findPlace(location);
		if (place) goToPlace(place);
		else session.setNotice("This link leads to cells that don't exist any more.");
	}
	/** Alt+Enter: open the link on the active cell. False if it has none. */
	function openLink(): boolean {
		const link = linkAt(selection().anchor);
		if (!link) return false;
		const target = safeTarget(link);
		if (target) window.open(target, "_blank", "noopener,noreferrer");
		else if (link.type === "Internal") followLink(link.location);
		else session.setNotice("This kind of address can't be opened from here.");
		return true;
	}

	// ── Named ranges ───────────────────────────────────────────────────────

	/** The cells that an address or a name stands for. */
	function findPlace(text: string): SheetArea | undefined {
		const id = sheetNow();
		const list = session.book().sheets();
		const place = readPlace(text, id, list);
		if (place) return place;
		const area = parseArea(text);
		if (area) return { sheet: id, area };
		const known = findName(namesNow(), text, id);
		return known && namedPlace(known, list);
	}
	const selectedReference = (): string =>
		fixedReference(session.book().sheetName(sheetNow()) ?? "", wholeLines(areaNow()));
	/** Goes where the name box says, or gives the selected cells the name in it. */
	function useName(text: string): void {
		const wanted = text.trim();
		if (wanted === "" || wanted === addressLabel()) return;
		const place = findPlace(wanted);
		if (place) goToPlace(place);
		else if (findName(namesNow(), wanted, sheetNow())) {
			session.setNotice(`“${wanted}” stands for a value, not for cells.`);
		} else if (session.role() === "viewer") {
			session.setNotice(`There are no cells called “${wanted}”.`);
		} else {
			const problem = saveName({ name: wanted, meaning: `=${selectedReference()}` });
			if (problem) session.setNotice(problem);
		}
	}
	/** What a name stands for, as somebody would write it. */
	function meaningOf(known: DefinedName): string {
		const place = namedPlace(known, sheets());
		if (!place) return localizeFormula(`=${known.formula}`, session.book().locale);
		return sheetPrefix(session.book().sheetName(place.sheet) ?? "") + shortName(place.area);
	}
	/** Adds a name or changes the one that is `known`, and says what is wrong otherwise. */
	function saveName(
		wanted: { name: string; meaning: string },
		known?: DefinedName,
	): string | undefined {
		const book = session.book();
		const name = wanted.name.trim();
		const isSame = (other: string) => other.toLowerCase() === name.toLowerCase();
		if (!book.canBeName(name)) {
			return "Names start with a letter, have no spaces and don't look like a cell.";
		}
		const isTaken = namesNow().some((other) => other.scope === known?.scope && isSame(other.name));
		if (isTaken && !(known && isSame(known.name))) return `There is a “${name}” already.`;
		const text = wanted.meaning.trim();
		const place = readPlace(text.replace(/^=/, ""), sheetNow(), book.sheets());
		if (!place && !/^=./.test(text)) return "Write the cells like this: A1:B9";
		const formula = place
			? fixedReference(book.sheetName(place.sheet) ?? "", place.area)
			: canonicalFormula(text, book.locale).slice(1);
		session.edit([
			{
				t: "name",
				name: known?.name ?? name,
				...(known?.scope === undefined ? {} : { scope: known.scope }),
				formula,
				...(known && known.name !== name ? { rename: name } : {}),
			},
		]);
		return undefined;
	}
	const removeName = ({ name, scope }: DefinedName): boolean =>
		session.edit([{ t: "name", name, ...(scope === undefined ? {} : { scope }), formula: null }]);

	// ── Conditional formatting ─────────────────────────────────────────────

	const rules = createMemo<readonly Rule[]>(() => {
		session.version();
		return session.book().extras(currentSheet(session.book().sheets())).rules;
	});
	/** The cells that a text such as "A1:B9, D:D" stands for. Undefined if it is something else. */
	function areasIn(text: string): Area[] | undefined {
		const id = sheetNow();
		const parts = text.split(/[,;\s]+/).filter(Boolean);
		const areas = parts.flatMap((part) => {
			const place = readPlace(part, id, session.book().sheets());
			return place?.sheet === id ? [place.area] : [];
		});
		return areas.length > 0 && areas.length === parts.length ? areas : undefined;
	}
	/** Adds a rule or changes the one with this id, and says what is wrong with it otherwise. */
	function saveRule(id: string | undefined, range: string, rule: RuleInput): string | undefined {
		const areas = areasIn(range);
		if (!areas) return "Write the cells of this sheet like this: A1:B9";
		const formulas = "formula" in rule ? [rule.formula, "formula2" in rule && rule.formula2] : [];
		for (const formula of formulas) {
			if (formula && !isFormula(formula)) return "This formula has a mistake.";
		}
		const saved = { id: id ?? createId(), areas, rule };
		session.edit([{ t: "rule", sheet: sheetNow(), rule: saved }]);
		return undefined;
	}
	function moveRule(id: string, step: 1 | -1): void {
		const list = session.book().extras(sheetNow()).rules;
		const at = list.findIndex((entry) => entry.id === id) + step;
		const rule = list[at - step];
		if (!rule || at < 0 || at >= list.length) return;
		session.edit([{ t: "rule", sheet: sheetNow(), rule, at }]);
	}
	const removeRule = (id: string): boolean =>
		session.edit([{ t: "removeRule", sheet: sheetNow(), id }]);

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
		locale,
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
		names,
		selectedName,
		selectedReference,
		useName,
		meaningOf,
		saveName,
		removeName,
		goToPlace,
		placeOf: (known: DefinedName) => namedPlace(known, sheets()),
		linking,
		linkAt,
		isOwnLink,
		startLink,
		stopLink: () => setLinking(undefined),
		saveLink,
		removeLink,
		followLink,
		openLink,
		rules,
		areasIn,
		saveRule,
		moveRule,
		removeRule,
		selectedArea: () => wholeLines(areaNow()),
		activeContent,
		activeStyle,
		select,
		move,
		visit,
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
		hiddenRuns,
		hide,
		unhide,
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
