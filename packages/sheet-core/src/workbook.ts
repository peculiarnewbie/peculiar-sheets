import {
	BorderStyle,
	BorderType,
	type CellStyle,
	type ExtendedCellStyle,
	type Link,
	Model,
	type WorksheetProperties,
} from "@peculiarnewbie/ironcalc-wasm";
import {
	applyExtra,
	confirmMessages,
	type Extras,
	invertExtra,
	NO_EXTRAS,
	repairExtras,
	repairRules,
	type SheetExtras,
	shiftExtras,
} from "./extras";
import { findHiddenRows } from "./filter";
import { isAddress, looksLinked } from "./links";
import { DEFAULT_LOCALE, type Locale, localeOf, showLocal } from "./locale";
import {
	type Area,
	type Axis,
	type CellInput,
	type ExtraOp,
	type InputOp,
	isExtraOp,
	isLookOp,
	type LinkInput,
	type LinkOp,
	MAX_COLS,
	MAX_ROWS,
	type NameOp,
	type Op,
	type PaintOp,
	type RemoveOp,
	type Settings,
	type SheetId,
	type SortOp,
	type StructuralOp,
} from "./ops";
import {
	areaName,
	offsetFormula,
	parseArea,
	renameInFormula,
	renameNameInFormula,
	sheetPrefix,
	shiftFormula,
} from "./refs";
import { mapRule, mapRules, type Rule, type RuleInput } from "./rules";
import { includeMerges, overlaps, runsOf } from "./shift";
import { cellAfterSort, destinations } from "./sort";
import { describeMoment, readTyped, shownParts, wouldChange } from "./typed";
import { formatUnit, resultUnit } from "./units";

/** Largest row and column that has ever held content, per sheet. */
export type Extents = Record<SheetId, { rows: number; cols: number }>;

export interface WorkbookSnapshot {
	bytes: Uint8Array;
	extents: Extents;
	/** Older documents lack the rules in it. The engine's bytes hold them as well. */
	extras?: Record<SheetId, Omit<SheetExtras, "rules"> & { rules?: readonly Rule[] }>;
	settings?: Settings;
}
export interface CurrentSnapshot extends WorkbookSnapshot {
	extras: Extras;
}

export interface WorkbookOptions {
	/** Whether to calculate formulas. The server only stores them. */
	evaluate?: boolean;
	/** Where TODAY() and NOW() are calculated for: by default, where this runs. */
	timeZone?: string;
}

export interface SheetInfo {
	id: SheetId;
	name: string;
}

/** A name that formulas can use, such as `price`. */
export interface DefinedName {
	name: string;
	/** The only sheet that knows it, if it isn't the whole document. */
	scope?: SheetId;
	/** What it stands for, such as `Sheet1!$A$1:$B$9`. */
	formula: string;
}

export interface CellView {
	text: string;
	kind: "empty" | "number" | "text" | "boolean" | "error";
	style: ExtendedCellStyle;
}

export type LinkedCell = [row: number, col: number, link: Link];

/** What a cell holds, as opposed to how it looks: for adding up, sorting and charts. */
export type CellValue =
	| { kind: "empty" }
	/** Dates and times are days since 30 December 1899, as in other spreadsheets. */
	| { kind: "number" | "date"; number: number }
	| { kind: "text" | "boolean" | "error"; text: string };

const LANGUAGE = "en";
/** Shows a number with every digit the engine will give out. */
const EXACT_FORMAT = "0.0000000000000000E+000";
const isDateFormat = (format: string) => {
	const { date, time } = shownParts(format);
	return date || time;
};
const BORDERS: Record<string, BorderType> = {
	All: BorderType.All,
	Inner: BorderType.Inner,
	Outer: BorderType.Outer,
	Top: BorderType.Top,
	Right: BorderType.Right,
	Bottom: BorderType.Bottom,
	Left: BorderType.Left,
	None: BorderType.None,
};

function engineArea(sheet: number, area: Area) {
	return { sheet, row: area.row, column: area.col, width: area.cols, height: area.rows };
}

/** A link without the fields the engine leaves empty. */
function plainLink(link: Link): Link {
	const tooltip = link.tooltip ? { tooltip: link.tooltip } : {};
	return link.type === "Internal"
		? { type: link.type, location: link.location, ...tooltip }
		: { type: link.type, target: link.target, ...tooltip };
}

/** What removing rows or columns, and inserting them again, makes of a formula. */
function cycle(formula: string, host: string, removal: RemoveOp, sheetName: string): string {
	const change = { axis: removal.axis, at: removal.at, count: removal.count, sheetName };
	const removed = shiftFormula(formula, host, { ...change, kind: "remove" }).text;
	return shiftFormula(removed, host, { ...change, kind: "insert" }).text;
}

function survives(formula: string, host: string, removal: RemoveOp, sheetName: string): boolean {
	return cycle(formula, host, removal, sheetName) === formula;
}

interface FormulaCell {
	sheet: SheetId;
	row: number;
	col: number;
	text: string;
}

/** Whether a formula is written properly, whatever its result. */
export function isFormula(text: string): boolean {
	const trial = new Model("trial", DEFAULT_LOCALE, "UTC", LANGUAGE);
	try {
		trial.setUserInput(0, 1, 1, text);
		return text.startsWith("=") && trial.getFormattedCellValue(0, 1, 1) !== "#ERROR!";
	} finally {
		trial.free();
	}
}

/**
 * The document. IronCalc owns contents, styles, geometry and evaluation; this
 * class gives it stable sheet ids, one entry point for every change, and an
 * exact inverse for each change so undo works per person in a shared document.
 */
export class Workbook {
	readonly #model: Model;
	readonly #evaluates: boolean;
	readonly #extents: Map<SheetId, { rows: number; cols: number }>;
	readonly #extras: Map<SheetId, SheetExtras>;
	/** Answers of `used`, until something changes. */
	readonly #used = new Map<SheetId, { rows: number; cols: number }>();
	/** Answers of `hiddenRows`, until something changes. */
	readonly #hidden = new Map<SheetId, ReadonlySet<number>>();
	/** Rows the engine was told that a filter hides. It forgets them with their sheet. */
	readonly #told = new Map<SheetId, ReadonlySet<number>>();
	/** Times a cell's format was changed for a moment to read what it hides. */
	#peeks = 0;
	#sheets: WorksheetProperties[] | undefined;
	/** The rules the engine was last given. */
	readonly #applied = new Map<SheetId, readonly Rule[]>();
	/** Links by "row,column", until something changes. */
	readonly #links = new Map<SheetId, ReadonlyMap<string, Link>>();
	#settings: Settings;
	#locale = localeOf(DEFAULT_LOCALE);
	/** Where this runs, for documents that name no time zone. */
	readonly #timeZone: string | undefined;

	private constructor(
		model: Model,
		{ extents, extras = {}, settings = {} }: Omit<WorkbookSnapshot, "bytes">,
		{ evaluate = true, timeZone }: WorkbookOptions,
	) {
		this.#model = model;
		this.#extras = new Map();
		this.#evaluates = evaluate;
		this.#extents = new Map(Object.entries(extents).map(([id, size]) => [Number(id), { ...size }]));
		this.#timeZone = timeZone;
		this.#settings = settings;
		// Evaluation runs once per batch in `apply`, not once per cell.
		model.pauseEvaluation();
		this.#sheetList().forEach(({ sheet_id }, index) => {
			const held = extras[sheet_id];
			const rules = held?.rules ?? this.#readRules(index);
			this.#applied.set(sheet_id, rules);
			if (held || rules.length > 0) this.#extras.set(sheet_id, { ...NO_EXTRAS, ...held, rules });
		});
		this.#useSettings();
		this.#evaluate();
	}

	#useSettings(): void {
		const { locale = DEFAULT_LOCALE, timeZone } = this.#settings;
		// Formulas typed later get the date format of the locale, so every copy needs it.
		this.#model.setDisplayLocale(locale);
		this.#locale = localeOf(locale);
		if (!this.#evaluates) return;
		const here = this.#timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
		try {
			this.#model.setTimezone(timeZone ?? here);
		} catch (cause) {
			console.warn("Unknown time zone, so TODAY() and NOW() are in UTC", cause);
		}
	}

	static create(name: string, options: WorkbookOptions = {}): Workbook {
		const model = new Model(name, "en", "UTC", LANGUAGE);
		return new Workbook(model, { extents: {} }, options);
	}

	static load(snapshot: WorkbookSnapshot, options: WorkbookOptions = {}): Workbook {
		const model = Model.fromBytes(snapshot.bytes, LANGUAGE);
		return new Workbook(model, snapshot, options);
	}

	/** Load engine bytes of unknown origin, such as an imported file. */
	static adopt(bytes: Uint8Array): Workbook {
		const workbook = Workbook.load({ bytes, extents: {} }, { evaluate: false });
		workbook.#sheetList().forEach(({ sheet_id }, index) => {
			const size = { rows: 0, cols: 0 };
			for (let col = 1; col <= MAX_COLS; col++) {
				const last = workbook.#model.getRowsWithData(index, col).at(-1);
				if (last !== undefined) {
					size.cols = col;
					size.rows = Math.max(size.rows, last);
				} else if (col > size.cols + 1_000) break;
			}
			workbook.#extents.set(sheet_id, size);
		});
		return workbook;
	}

	snapshot(): CurrentSnapshot {
		return {
			bytes: this.#model.toBytes(),
			extents: Object.fromEntries(this.#extents),
			extras: Object.fromEntries(this.#extras),
			...(Object.keys(this.#settings).length > 0 ? { settings: this.#settings } : {}),
		};
	}

	dispose(): void {
		this.#model.free();
	}

	// ── Reading ────────────────────────────────────────────────────────────

	#sheetList(): WorksheetProperties[] {
		this.#sheets ??= this.#model.getWorksheetsProperties();
		return this.#sheets;
	}

	#index(sheet: SheetId): number {
		const index = this.#sheetList().findIndex((entry) => entry.sheet_id === sheet);
		if (index < 0) throw new Error(`Sheet ${sheet} does not exist`);
		return index;
	}

	sheets(): SheetInfo[] {
		return this.#sheetList().map(({ sheet_id, name }) => ({ id: sheet_id, name }));
	}

	sheetName = (sheet: SheetId): string | undefined =>
		this.#sheetList().find((entry) => entry.sheet_id === sheet)?.name;

	/** The last row and column that ever held something typed. The same in every copy. */
	extent(sheet: SheetId): { rows: number; cols: number } {
		return this.#extents.get(sheet) ?? { rows: 0, cols: 0 };
	}

	/** The last row and column in use, with the cells that a formula in another cell fills. */
	used(sheet: SheetId): { rows: number; cols: number } {
		const known = this.#used.get(sheet);
		if (known) return known;
		const index = this.#index(sheet);
		const { rows, cols } = this.extent(sheet);
		const used = { rows, cols };
		// Formulas are inside the extent, so whatever they fill beyond it starts right
		// next to it.
		const include = (row: number, col: number) => {
			const filled = this.#filledBy(index, row, col);
			if (!filled) return;
			used.rows = Math.max(used.rows, filled.row + filled.rows - 1);
			used.cols = Math.max(used.cols, filled.col + filled.cols - 1);
		};
		if (rows > 0 && rows < MAX_ROWS) {
			for (const col of this.#model.getColumnsWithData(index, rows + 1)) include(rows + 1, col);
		}
		if (cols > 0 && cols < MAX_COLS) {
			for (const row of this.#model.getRowsWithData(index, cols + 1)) include(row, cols + 1);
		}
		this.#used.set(sheet, used);
		return used;
	}

	/** The block this cell belongs to, if a formula in another cell fills it. */
	filledBy(sheet: SheetId, row: number, col: number): Area | undefined {
		return this.#filledBy(this.#index(sheet), row, col);
	}

	#filledBy(index: number, row: number, col: number): Area | undefined {
		const place = this.#model.getCellArrayStructure(index, row, col);
		if (typeof place === "string") return undefined;
		const block =
			"DynamicChild" in place
				? place.DynamicChild
				: "ArrayChild" in place
					? place.ArrayChild
					: undefined;
		return block && { row: block[0], col: block[1], cols: block[2], rows: block[3] };
	}

	get settings(): Settings {
		return this.#settings;
	}

	/** How numbers and dates are written in this document. */
	get locale(): Locale {
		return this.#locale;
	}

	/** The sheet's filter, charts, comments and rules. */
	extras(sheet: SheetId): SheetExtras {
		return this.#extras.get(sheet) ?? NO_EXTRAS;
	}

	/** Rows the sheet's filter hides, in ascending order. SUBTOTAL leaves the same ones out. */
	hiddenRows(sheet: SheetId): ReadonlySet<number> {
		let rows = this.#hidden.get(sheet);
		if (!rows) {
			rows = findHiddenRows(this, sheet);
			this.#hidden.set(sheet, rows);
		}
		return rows;
	}

	/** What to type to get exactly this cell. Empty if a formula in another cell fills it. */
	content(sheet: SheetId, row: number, col: number): string {
		return this.#content(this.#index(sheet), row, col);
	}

	#content(index: number, row: number, col: number): string {
		const model = this.#model;
		const text = model.getCellContent(index, row, col);
		if (text === "" || text.startsWith("=")) return text;
		if (this.#filledBy(index, row, col)) return "";
		const type = model.getCellType(index, row, col);
		if (type === 2) {
			const isMarked =
				text.startsWith("'") && model.getCellStyle(index, row, col).style.quote_prefix;
			return !isMarked && wouldChange(text) ? `'${text}` : text;
		}
		if (type !== 1 || !Number.isNaN(Number(text))) return text;
		// Dates and times read the way they are shown, which may leave a part of them out.
		this.#setFormat(index, row, col, "general");
		const exact = model.getCellContent(index, row, col);
		model.undo();
		// Emptying the queue costs more than all of the above, so do it now and then.
		this.#peeks += 1;
		if (this.#peeks % 1_000 === 0) model.flushSendQueue();
		const typed = readTyped(text);
		return typed && Math.abs(typed.number - Number(exact)) < 1e-9 ? text : exact;
	}

	/** Whether nothing was typed here and no formula fills it. */
	isEmpty(sheet: SheetId, row: number, col: number): boolean {
		return this.#model.getCellContent(this.#index(sheet), row, col) === "";
	}

	/** What to show somebody who is about to edit this cell. */
	editText(sheet: SheetId, row: number, col: number): string {
		const index = this.#index(sheet);
		const shown = this.#model.getCellContent(index, row, col);
		const content = this.#content(index, row, col);
		const exact = Number(content || Number.NaN);
		if (!Number.isNaN(exact) && Number.isNaN(Number(shown))) {
			return describeMoment(exact, this.#locale);
		}
		if (this.#locale.id === DEFAULT_LOCALE) return shown;
		const type = this.#model.getCellType(index, row, col);
		// The cell may show a date in a way that nobody types where this locale is from.
		const typed = type === 1 ? readTyped(content) : undefined;
		if (typed) return describeMoment(typed.number, this.#locale);
		return showLocal(shown, type === 2, this.#locale);
	}

	displayText(sheet: SheetId, row: number, col: number): string {
		return this.#model.getFormattedCellValue(this.#index(sheet), row, col);
	}

	cell(sheet: SheetId, row: number, col: number): CellView {
		const index = this.#index(sheet);
		const text = this.#model.getFormattedCellValue(index, row, col);
		const type = this.#model.getCellType(index, row, col);
		return {
			text,
			kind:
				text === ""
					? "empty"
					: type === 1
						? "number"
						: type === 4
							? "boolean"
							: type === 16
								? "error"
								: "text",
			style: this.#model.getCellStyle(index, row, col),
		};
	}

	/** The values in a block, row by row. */
	values(sheet: SheetId, area: Area): CellValue[][] {
		const model = this.#model;
		const index = this.#index(sheet);
		const grid: CellValue[][] = Array.from({ length: area.rows }, () => []);
		for (let c = 0; c < area.cols; c++) {
			const col = area.col + c;
			/** Rows whose number is not in their contents, grouped into runs. */
			const calculated: { from: number; to: number }[] = [];
			for (let r = 0; r < area.rows; r++) {
				const row = area.row + r;
				const type = model.getCellType(index, row, col);
				const content = model.getCellContent(index, row, col);
				let value: CellValue = { kind: "empty" };
				if (type !== 1) {
					const text = model.getFormattedCellValue(index, row, col);
					value = { kind: type === 4 ? "boolean" : type === 16 ? "error" : "text", text };
				} else if (content !== "") {
					const number = Number(content);
					// A date is typed as text, so its contents read as one, too.
					const isDate = Number.isNaN(number)
						? !content.startsWith("=") || this.#showsDate(index, row, col)
						: false;
					value = { kind: isDate ? "date" : "number", number };
					if (Number.isNaN(number)) {
						const run = calculated.at(-1);
						if (run?.to === row - 1) run.to = row;
						else calculated.push({ from: row, to: row });
					}
				}
				grid[r]?.push(value);
			}
			for (const { from, to } of calculated) {
				// The engine only hands out calculated numbers as text, rounded for display.
				// So show them in full for a moment, and take that back.
				const run = { row: from, col, rows: to - from + 1, cols: 1 };
				model.updateRangeStyle(engineArea(index, run), "num_fmt", EXACT_FORMAT);
				for (let row = from; row <= to; row++) {
					const value = grid[row - area.row]?.[c];
					if (value && "number" in value) {
						// Its last digit is not reliable: 2400 may read 2399.99999999999.
						const shown = model.getFormattedCellValue(index, row, col);
						const exact = Number(shown.replace(this.#locale.decimal, "."));
						value.number = Number(exact.toPrecision(14));
					}
				}
				model.undo();
			}
			if (calculated.length > 0) model.flushSendQueue();
		}
		return grid;
	}

	#showsDate(index: number, row: number, col: number): boolean {
		return isDateFormat(this.#format(index, row, col));
	}

	/** The style a cell has itself, whatever conditional formatting makes of it. */
	style(sheet: SheetId, row: number, col: number): CellStyle {
		return this.#model.getOwnCellStyle(this.#index(sheet), row, col);
	}

	shownStyle(sheet: SheetId, row: number, col: number): CellStyle {
		return this.#model.getCellStyle(this.#index(sheet), row, col).style;
	}

	/** The style of cells that nobody formatted. The last cell of a sheet stands for them. */
	plainStyle(sheet: SheetId): CellStyle {
		return this.style(sheet, MAX_ROWS, MAX_COLS);
	}

	/**
	 * Switches the references at the selected part of a formula from A1 to $A$1, A$1, $A1
	 * and back, as F4 does.
	 */
	cycleReference(
		text: string,
		from: number,
		to: number,
	): { text: string; from: number; to: number } {
		// The engine counts characters, and JavaScript the halves of some of them.
		const count = (end: number) => Array.from(text.slice(0, end)).length;
		const [next, start, end] = this.#model.cycleReference(text, count(from), count(to));
		const chars = Array.from(next);
		const place = (position: number) => chars.slice(0, position).join("").length;
		return { text: next, from: place(start), to: place(end) };
	}

	color(color: CellStyle["fill"]["color"]): string | undefined {
		return color === undefined ? undefined : this.#model.resolveColor(color);
	}

	/** Its height or width in pixels: nothing if it is hidden, except by a filter. */
	size(sheet: SheetId, axis: Axis, position: number): number {
		return this.#size(this.#index(sheet), axis, position);
	}

	#size(index: number, axis: Axis, position: number): number {
		return axis === "row"
			? this.#model.getRowHeight(index, position)
			: this.#model.getColumnWidth(index, position);
	}

	/** Whether somebody hid this row or column. What the filter hides is in `hiddenRows`. */
	isHidden(sheet: SheetId, axis: Axis, position: number): boolean {
		return this.size(sheet, axis, position) === 0;
	}

	/** The links on cells of a block, without those that formulas make. */
	links(sheet: SheetId, area: Area): LinkedCell[] {
		return Array.from(this.#linksIn(this.#index(sheet), area), ([key, link]) => {
			const [row = 1, col = 1] = key.split(",").map(Number);
			return [row, col, link];
		});
	}

	/** The link on a cell, or the one its HYPERLINK formula makes. */
	link(sheet: SheetId, row: number, col: number): Link | undefined {
		let links = this.#links.get(sheet);
		if (!links) {
			const found = this.#model.getLinks(this.#index(sheet));
			links = new Map(found.map((link) => [`${link.row},${link.column}`, plainLink(link)]));
			this.#links.set(sheet, links);
		}
		return links.get(`${row},${col}`);
	}

	/** Every name that formulas can use, and those Excel uses for its own purposes. */
	names(): DefinedName[] {
		return this.#model.getDefinedNameList().map(({ name, scope, formula }) => {
			const sheet = typeof scope === "number" ? this.#sheetList()[scope]?.sheet_id : undefined;
			return { name, ...(sheet === undefined ? {} : { scope: sheet }), formula };
		});
	}

	/** Whether formulas could use this as a name: not "A1", "R1C1" or "my price". */
	canBeName(name: string): boolean {
		try {
			this.#model.isValidDefinedName(name, undefined, this.#anyPlace());
			return true;
		} catch (cause) {
			// The engine only says so by throwing. It does for names in use as well.
			return this.names().some((known) => known.name.toLowerCase() === name.toLowerCase());
		}
	}

	frozen(sheet: SheetId): { rows: number; cols: number } {
		const index = this.#index(sheet);
		return {
			rows: this.#model.getFrozenRowsCount(index),
			cols: this.#model.getFrozenColumnsCount(index),
		};
	}

	merges(sheet: SheetId): Area[] {
		return this.#model
			.getMergedCells(this.#index(sheet))
			.map(({ row, column, width, height }) => ({ row, col: column, rows: height, cols: width }));
	}

	/** Every cell that isn't empty, column by column: its formula, or else its value. */
	*contents(sheet: SheetId): Generator<CellInput> {
		const index = this.#index(sheet);
		const { cols } = this.extent(sheet);
		for (let col = 1; col <= cols; col++) {
			for (const row of this.#model.getRowsWithData(index, col)) {
				const text = this.#model.getCellContent(index, row, col);
				if (text !== "") yield [row, col, text];
			}
		}
	}

	#formulas(): FormulaCell[] {
		return this.sheets().flatMap(({ id }) => {
			const found: FormulaCell[] = [];
			for (const [row, col, text] of this.contents(id)) {
				if (text.startsWith("=")) found.push({ sheet: id, row, col, text });
			}
			return found;
		});
	}

	// ── Changing ───────────────────────────────────────────────────────────

	/** Apply a batch and recalculate once. Throws if the engine refuses an operation. */
	apply(ops: readonly Op[]): void {
		try {
			for (const op of ops) this.#applyOne(op);
		} finally {
			this.#update(ops);
		}
	}

	/** Take over what the server filled in for operations that were already applied here. */
	confirm(ops: readonly Op[]): void {
		for (const [sheet, extras] of this.#extras) {
			this.#extras.set(sheet, confirmMessages(extras, ops));
		}
	}

	/** Apply a batch and return the operations that undo it. */
	applyInvertible(ops: readonly Op[]): Op[] {
		const inverse: Op[][] = [];
		try {
			for (const op of ops) inverse.push(this.#applyOneInvertible(op));
		} finally {
			this.#update(ops);
		}
		return inverse.reverse().flat();
	}

	/** Recalculate as far as these operations call for it. */
	#update(ops: readonly Op[]): void {
		const isRule = (op: Op) => op.t === "rule" || op.t === "removeRule";
		if (!ops.every(isExtraOp) || ops.some(isRule)) this.#evaluate(this.#typedCells(ops));
		else if (ops.some((op) => op.t === "filter")) {
			this.#hidden.clear();
			this.#evaluateFilters();
		}
	}

	/**
	 * The cells that these operations typed in, as the engine takes them, if that is all that
	 * matters to formulas.
	 */
	#typedCells(ops: readonly Op[]): Int32Array | undefined {
		const cells: number[] = [];
		for (const op of ops) {
			if (op.t === "input") {
				const index = this.#sheetList().findIndex(({ sheet_id }) => sheet_id === op.sheet);
				if (index < 0) return undefined;
				for (const [row, col] of op.cells) cells.push(index, row, col);
			} else if (!isExtraOp(op) && !isLookOp(op)) return undefined;
		}
		return Int32Array.from(cells);
	}

	/** Calculates every formula, or those that depend on cells with other contents. */
	#evaluate(changed?: Int32Array): void {
		this.#used.clear();
		this.#hidden.clear();
		this.#links.clear();
		if (this.#evaluates) {
			if (changed) this.#model.evaluateCells(changed);
			else this.#model.evaluate();
		}
		this.#evaluateFilters();
		// The engine queues diffs for its own sync protocol, which is not used here.
		this.#model.flushSendQueue();
	}

	/**
	 * What a filter hides depends on what cells show, and SUBTOTAL on what a filter hides. So
	 * if other rows are hidden now, calculate once more. The rows stay as they are after that,
	 * even if a SUBTOTAL inside the filtered cells would hide yet others.
	 */
	#evaluateFilters(): void {
		if (!this.#evaluates) return;
		let isStale = false;
		this.#sheetList().forEach(({ sheet_id }, index) => {
			const rows = this.hiddenRows(sheet_id);
			const before = this.#told.get(sheet_id);
			if (rows.size === (before?.size ?? 0) && [...rows].every((row) => before?.has(row))) return;
			this.#model.setFilteredRows(index, Int32Array.from(rows));
			this.#told.set(sheet_id, rows);
			isStale = true;
		});
		if (!isStale) return;
		this.#used.clear();
		this.#model.evaluate();
	}

	#applyOne(op: Op): void {
		const model = this.#model;
		if (op.t === "addSheet") {
			model.newSheet();
			this.#sheets = undefined;
			return;
		}
		if (op.t === "settings") {
			this.#settings = op.settings;
			this.#useSettings();
			return;
		}
		if (op.t === "name") {
			this.#define(op);
			return;
		}
		const index = this.#index(op.sheet);
		if (isExtraOp(op)) {
			this.#extras.set(op.sheet, applyExtra(this.extras(op.sheet), op));
			this.#applyRules();
			return;
		}
		switch (op.t) {
			case "input": {
				const extent = { ...this.extent(op.sheet) };
				for (const [row, col, text, format] of op.cells) {
					this.#type(index, row, col, text, format);
					if (text === "") continue;
					extent.rows = Math.max(extent.rows, row);
					extent.cols = Math.max(extent.cols, col);
				}
				this.#extents.set(op.sheet, extent);
				return;
			}
			case "style":
				model.updateRangeStyle(engineArea(index, op.area), op.path, op.value);
				return;
			case "paint": {
				const { row, col, grid, palette } = op;
				const painted = { row, col, rows: grid.length, cols: grid[0]?.length ?? 0 };
				// The engine cannot select a part of a merged cell, so what is around stays as it is.
				const area = includeMerges(painted, this.merges(op.sheet));
				model.setSelectedSheet(index);
				model.setSelectedCell(area.row, area.col);
				const last = { row: area.row + area.rows - 1, col: area.col + area.cols - 1 };
				model.setSelectedRange(area.row, area.col, last.row, last.col);
				model.onPasteStyles(
					Array.from({ length: area.rows }, (_, r) =>
						Array.from({ length: area.cols }, (_, c) => {
							const entry = grid[area.row + r - row]?.[area.col + c - col];
							if (entry === undefined) {
								return model.getOwnCellStyle(index, area.row + r, area.col + c);
							}
							const style = palette[entry];
							if (!style) throw new Error("Paint refers to a missing style");
							return style;
						}),
					),
				);
				return;
			}
			case "border":
				model.setAreaWithBorder(engineArea(index, op.area), {
					item: { style: BorderStyle.Thin, color: op.color || "#000000" },
					type: BORDERS[op.kind] ?? BorderType.All,
				});
				return;
			case "insert": {
				if (op.axis === "row") model.insertRows(index, op.at, op.count);
				else model.insertColumns(index, op.at, op.count);
				const extent = { ...this.extent(op.sheet) };
				if (op.axis === "row" && op.at <= extent.rows) extent.rows += op.count;
				if (op.axis === "col" && op.at <= extent.cols) extent.cols += op.count;
				extent.rows = Math.min(extent.rows, MAX_ROWS);
				extent.cols = Math.min(extent.cols, MAX_COLS);
				this.#extents.set(op.sheet, extent);
				this.#shiftRest(op);
				return;
			}
			case "remove":
				this.#remove(op, index, this.#formulas());
				return;
			case "size":
				if (op.axis === "row") model.setRowsHeight(index, op.from, op.to, op.px);
				else model.setColumnsWidth(index, op.from, op.to, op.px);
				return;
			case "hide":
				if (op.axis === "row") model.setRowsHidden(index, op.from, op.to, op.hidden);
				else model.setColumnsHidden(index, op.from, op.to, op.hidden);
				return;
			case "link":
				for (const [row, col, link] of op.cells) {
					if (link) model.setCellLink(index, row, col, link);
					else this.#unlink(index, row, col);
				}
				return;
			case "freeze":
				if (op.axis === "row") model.setFrozenRowsCount(index, op.count);
				else model.setFrozenColumnsCount(index, op.count);
				return;
			case "merge": {
				// The engine refuses to merge several filled cells. Keep the first value,
				// as other spreadsheets do, so a concurrent edit cannot make this fail.
				const [captured] = this.#captureInput(op.sheet, op.area);
				if (captured?.t === "input") {
					const [first, ...rest] = captured.cells;
					for (const [row, col] of rest) this.#type(index, row, col, "");
					if (first && (first[0] !== op.area.row || first[1] !== op.area.col)) {
						const link = model.getCellLink(index, first[0], first[1]);
						this.#type(index, first[0], first[1], "");
						this.#type(index, op.area.row, op.area.col, first[2]);
						if (link) model.setCellLink(index, op.area.row, op.area.col, link);
					}
				}
				model.mergeCells(engineArea(index, op.area));
				return;
			}
			case "unmerge":
				model.unmergeCells(engineArea(index, op.area));
				return;
			case "sort":
				this.#sort(op, index);
				return;
			case "removeSheet":
				model.deleteSheet(index);
				this.#told.delete(op.sheet);
				this.#applied.delete(op.sheet);
				this.#links.delete(op.sheet);
				this.#extents.delete(op.sheet);
				this.#extras.delete(op.sheet);
				break;
			case "duplicateSheet": {
				const before = new Set(this.sheets().map((entry) => entry.id));
				model.duplicateSheet(index);
				this.#sheets = undefined;
				for (const { id } of this.sheets()) {
					if (before.has(id)) continue;
					this.#extents.set(id, { ...this.extent(op.sheet) });
					// Comments belong to the original.
					this.#extras.set(id, { ...this.extras(op.sheet), threads: [] });
					// The engine copied them, too.
					this.#applied.set(id, this.extras(op.sheet).rules);
				}
				break;
			}
			case "renameSheet": {
				const before = this.sheetName(op.sheet) ?? op.name;
				model.renameSheet(index, op.name);
				this.#sheets = undefined;
				// It changes the formulas in cells and names, but not these.
				this.#restate((formula) => renameInFormula(formula, before, op.name));
				break;
			}
			case "moveSheet":
				model.moveSheet(index, Math.min(op.to, this.#sheetList().length - 1));
				break;
		}
		this.#sheets = undefined;
	}

	#type(index: number, row: number, col: number, text: string, format?: string): void {
		if (text === "") {
			this.#unlink(index, row, col);
			this.#model.setUserInput(index, row, col, "");
			return;
		}
		const typed = format === undefined ? readTyped(text) : { number: Number(text), format };
		if (!typed || ("known" in typed && typed.known)) {
			this.#model.setUserInput(index, row, col, text);
			if (text.startsWith("=")) this.#correctFormat(index, row, col, text);
			return;
		}
		this.#model.setUserInput(index, row, col, String(typed.number));
		const wanted = shownParts(typed.format);
		const current = shownParts(this.#format(index, row, col));
		// The format somebody chose stays if it can show what was typed.
		if (wanted.date ? current.date : wanted.time && current.time) return;
		this.#setFormat(index, row, col, typed.format);
	}

	/** Takes the link off a cell, and the look that it gave the cell. */
	#unlink(index: number, row: number, col: number): void {
		if (!this.#model.getCellLink(index, row, col)) return;
		this.#model.deleteCellLink(index, row, col);
		if (!looksLinked(this.#model.getCellStyle(index, row, col).style)) return;
		const cell = engineArea(index, { row, col, rows: 1, cols: 1 });
		this.#model.updateRangeStyle(cell, "font.u", "false");
		this.#model.updateRangeStyle(cell, "font.color", "");
	}

	/** Links on cells of this block that are not made by a formula, by "row,column". */
	#linksIn(index: number, area: Area): Map<string, Link> {
		const found = new Map<string, Link>();
		for (const link of this.#model.getLinks(index)) {
			const { row, column: col } = link;
			if (link.dynamic || !overlaps(area, { row, col, rows: 1, cols: 1 })) continue;
			found.set(`${row},${col}`, plainLink(link));
		}
		return found;
	}

	#anyPlace(): string {
		return `${sheetPrefix(this.#sheetList()[0]?.name ?? "")}$A$1`;
	}

	#define({ name, scope, formula, rename }: NameOp): void {
		const model = this.#model;
		// It went with its sheet.
		if (scope !== undefined && this.sheetName(scope) === undefined) return;
		const within = scope === undefined ? undefined : this.#index(scope);
		const isKnown = (candidate: string) =>
			this.names().some(
				(known) => known.scope === scope && known.name.toLowerCase() === candidate.toLowerCase(),
			);
		if (formula === null) {
			if (isKnown(name)) model.deleteDefinedName(name, within);
			return;
		}
		if (!isKnown(name)) {
			const wanted = rename ?? name;
			if (isKnown(wanted)) model.updateDefinedName(wanted, within, wanted, within, formula);
			else {
				// It takes new names for places only, but does not mind what they stand for later.
				model.newDefinedName(wanted, within, this.#anyPlace());
				model.updateDefinedName(wanted, within, wanted, within, formula);
			}
			return;
		}
		const isFree = rename?.toLowerCase() === name.toLowerCase() || !isKnown(rename ?? name);
		const next = rename !== undefined && isFree ? rename : name;
		model.updateDefinedName(name, within, next, within, formula);
		if (next !== name) this.#restate((text) => renameNameInFormula(text, name, next));
	}

	/** Reads the rules of a file, or of a document from before they were kept here. */
	#readRules(index: number): Rule[] {
		const model = this.#model;
		return model.getConditionalFormattingList(index).flatMap((found, place): Rule[] => {
			const areas = found.range.split(/\s+/).flatMap((name) => parseArea(name) ?? []);
			if (areas.length === 0) return [];
			const format = model.getDxfForConditionalFormatting(index, found.index);
			const { dxf_id: _, ...held } = found.cf_rule as RuleInput & { dxf_id?: number };
			const rule = { ...held, ...(format ? { format } : {}) } as RuleInput;
			const withSign = (formula: string) => (formula.startsWith("=") ? formula : `=${formula}`);
			// The same in every copy, and only until somebody changes the rule.
			return [{ id: `r${place + 1}`, areas, rule: mapRule(rule, withSign) }];
		});
	}

	/** Gives the engine the rules it does not have yet. */
	#applyRules(): void {
		const model = this.#model;
		this.#sheetList().forEach(({ sheet_id }, index) => {
			const { rules } = this.extras(sheet_id);
			if (rules === (this.#applied.get(sheet_id) ?? NO_EXTRAS.rules)) return;
			this.#applied.set(sheet_id, rules);
			for (let left = model.getConditionalFormattingList(index).length; left > 0; left--) {
				model.deleteConditionalFormatting(index, left - 1);
			}
			// The one added last wins.
			for (const { areas, rule } of rules.toReversed()) {
				model.addConditionalFormatting(index, areas.map(areaName).join(" "), rule);
			}
		});
	}

	/**
	 * Changes the formulas in rules, and the places that links lead to. `settled` is a sheet
	 * whose rules have changed already.
	 */
	#restate(change: (formula: string, sheet: SheetId) => string, settled?: SheetId): void {
		this.#sheetList().forEach(({ sheet_id }, index) => {
			const extras = this.extras(sheet_id);
			const rules = mapRules(extras.rules, (formula) => change(formula, sheet_id));
			if (rules !== extras.rules && sheet_id !== settled) {
				this.#extras.set(sheet_id, { ...extras, rules });
			}
			for (const found of this.#model.getLinks(index)) {
				if (found.dynamic || found.type !== "Internal") continue;
				const location = change(`=${found.location}`, sheet_id).slice(1);
				if (location === found.location) continue;
				const link = plainLink({ ...found, location });
				this.#model.setCellLink(index, found.row, found.column, link);
			}
		});
		this.#applyRules();
	}

	/** Lets everything follow inserted or removed rows that the engine does not move. */
	#shiftRest(change: StructuralOp): void {
		const sheetName = this.sheetName(change.sheet) ?? "";
		const shift = { ...change, kind: change.t, sheetName };
		this.#extras.set(change.sheet, shiftExtras(this.extras(change.sheet), change, sheetName));
		this.#restate((formula, sheet) => {
			return shiftFormula(formula, this.sheetName(sheet) ?? "", shift).text;
		}, change.sheet);
		for (const known of this.names()) {
			// Names always say which sheet they mean.
			const formula = shiftFormula(`=${known.formula}`, "", shift).text.slice(1);
			if (formula !== known.formula) this.#define({ t: "name", ...known, formula });
		}
	}

	#format(index: number, row: number, col: number): string {
		return this.#model.getCellStyle(index, row, col).style.num_fmt;
	}

	#setFormat(index: number, row: number, col: number, format: string): void {
		const cell = engineArea(index, { row, col, rows: 1, cols: 1 });
		this.#model.updateRangeStyle(cell, "num_fmt", format);
	}

	/** The engine shows a difference of dates as a date, and 25 hours as 1:00. */
	#correctFormat(index: number, row: number, col: number, formula: string): void {
		const format = this.#format(index, row, col);
		const given = formatUnit(format);
		if (given === "number" || given === "length") return;
		const unit = resultUnit(formula, (cell) => {
			const name = cell.sheet?.toLowerCase();
			const sheet = this.#sheetList().findIndex((entry) => entry.name.toLowerCase() === name);
			if (name !== undefined && sheet < 0) return "number";
			return formatUnit(this.#format(name === undefined ? index : sheet, cell.row, cell.col));
		});
		if (unit === "number") this.#setFormat(index, row, col, "general");
		if (unit === "length")
			this.#setFormat(index, row, col, /s/i.test(format) ? "[h]:mm:ss" : "[h]:mm");
	}

	/**
	 * Remove rows or columns. The engine turns a range into #REF! as soon as one
	 * end is removed; spreadsheets shrink it instead, so those formulas are
	 * restated afterwards.
	 */
	#remove(op: RemoveOp, index: number, formulas: readonly FormulaCell[]): void {
		const sheetName = this.sheetName(op.sheet) ?? "";
		const change = {
			kind: "remove" as const,
			axis: op.axis,
			at: op.at,
			count: op.count,
			sheetName,
		};
		const last = op.at + op.count - 1;
		const repairs: FormulaCell[] = [];
		for (const cell of formulas) {
			const shifted = shiftFormula(cell.text, this.sheetName(cell.sheet) ?? "", change);
			if (!shifted.shrunk) continue;
			const position = cell[op.axis];
			const here = cell.sheet === op.sheet;
			if (here && position >= op.at && position <= last) continue;
			repairs.push({
				...cell,
				text: shifted.text,
				[op.axis]: here && position > last ? position - op.count : position,
			});
		}
		if (op.axis === "row") this.#model.deleteRows(index, op.at, op.count);
		else this.#model.deleteColumns(index, op.at, op.count);
		for (const cell of repairs) {
			const at = this.#index(cell.sheet);
			const format = this.#format(at, cell.row, cell.col);
			this.#model.setUserInput(at, cell.row, cell.col, cell.text);
			this.#setFormat(at, cell.row, cell.col, format);
		}
		const extent = { ...this.extent(op.sheet) };
		const key = op.axis === "row" ? "rows" : "cols";
		extent[key] -= Math.max(0, Math.min(last, extent[key]) - op.at + 1);
		this.#extents.set(op.sheet, extent);
		this.#shiftRest(op);
	}

	/** Rows with merged cells cannot trade places; the editor says so before it gets here. */
	#canSort({ sheet, area }: SortOp): boolean {
		return !this.merges(sheet).some((merge) => overlaps(merge, area));
	}

	#sort(op: SortOp, index: number): void {
		if (!this.#canSort(op)) return;
		const { sheet, area, order } = op;
		const { row, col, cols } = area;
		const styles = this.capturePaint(sheet, area);
		const links = this.#linksIn(index, area);
		const contents = order.map((_, r) =>
			Array.from({ length: cols }, (_, c) => this.#content(index, row + r, col + c)),
		);
		const extent = { ...this.extent(sheet) };
		order.forEach((source, target) => {
			if (source === target) return;
			contents[source]?.forEach((text, c) => {
				if (text === "" && contents[target]?.[c] === "") return;
				const moved = offsetFormula(text, target - source, 0);
				this.#type(index, row + target, col + c, moved);
				if (moved !== "") extent.rows = Math.max(extent.rows, row + target);
			});
		});
		this.#extents.set(sheet, extent);
		// Links go with their text. Typing an address made links of its own.
		for (const key of this.#linksIn(index, area).keys()) {
			const [r = 1, c = 1] = key.split(",").map(Number);
			this.#model.deleteCellLink(index, r, c);
		}
		const places = destinations(order);
		for (const [key, link] of links) {
			const [r = 1, c = 1] = key.split(",").map(Number);
			this.#model.setCellLink(index, row + (places[r - row] ?? 0), c, link);
		}
		// Typing can change formats, so these come last.
		const plain = JSON.stringify(styles.grid[0]);
		if (styles.palette.length > 1 && styles.grid.some((cells) => JSON.stringify(cells) !== plain)) {
			this.#applyOne({ ...styles, grid: order.map((source) => styles.grid[source] ?? []) });
		} else this.#applyOne(styles);
		const extras = this.extras(sheet);
		this.#extras.set(sheet, {
			...extras,
			threads: extras.threads.map((thread) =>
				thread.cell ? { ...thread, cell: cellAfterSort(op, places, thread.cell) } : thread,
			),
		});
	}

	#sortInvertible(op: SortOp): Op[] {
		if (!this.#canSort(op)) return [];
		const { sheet, area, order } = op;
		// A reference pushed off the sheet does not come back with its row.
		const repairs: CellInput[] = [];
		order.forEach((source, target) => {
			for (let col = area.col; source !== target && col < area.col + area.cols; col++) {
				const text = this.content(sheet, area.row + source, col);
				if (!text.startsWith("=")) continue;
				const moved = offsetFormula(text, target - source, 0);
				if (offsetFormula(moved, source - target, 0) === text) continue;
				repairs.push([area.row + source, col, text]);
			}
		});
		const typed = this.#captureTyped(sheet, repairs);
		this.#applyOne(op);
		return [{ ...op, order: destinations(order) }, ...typed];
	}

	/** Current styles of a block, as an operation that restores them. */
	capturePaint(sheet: SheetId, area: Area): PaintOp {
		const index = this.#index(sheet);
		const palette: CellStyle[] = [];
		const known = new Map<string, number>();
		const grid = Array.from({ length: area.rows }, (_, r) =>
			Array.from({ length: area.cols }, (_, c) => {
				const style = this.#model.getOwnCellStyle(index, area.row + r, area.col + c);
				const key = JSON.stringify(style);
				let entry = known.get(key);
				if (entry === undefined) {
					entry = palette.push(style) - 1;
					known.set(key, entry);
				}
				return entry;
			}),
		);
		return { t: "paint", sheet, row: area.row, col: area.col, palette, grid };
	}

	/** Types these cells again. A formula can choose a format as it is typed, so those follow. */
	#captureTyped(sheet: SheetId, cells: readonly CellInput[]): Op[] {
		if (cells.length === 0) return [];
		const columns = Map.groupBy(cells, ([, col]) => col);
		const looks = Array.from(columns, ([col, inside]) => {
			const rows = inside.map(([row]) => row).sort((a, b) => a - b);
			return runsOf(rows).map(({ at, length }) =>
				this.capturePaint(sheet, { row: at, col, rows: length, cols: 1 }),
			);
		});
		return [{ t: "input", sheet, cells: [...cells] }, ...looks.flat()];
	}

	/** Contents and links of a block, as operations that restore them. The look comes after. */
	#captureContents(sheet: SheetId, area: Area): Op[] {
		const inputs = this.#captureInput(sheet, area);
		const cells: LinkInput[] = this.links(sheet, area);
		const linked = new Set(cells.map(([row, col]) => `${row},${col}`));
		for (const [row, col, text] of inputs.flatMap((op) => (op.t === "input" ? op.cells : []))) {
			// Somebody took the link off this one, and typing it would bring that back.
			if (isAddress(text) && !linked.has(`${row},${col}`)) cells.push([row, col, null]);
		}
		return cells.length > 0 ? [...inputs, { t: "link", sheet, cells }] : inputs;
	}

	/** Contents of a block, as an operation that types them back in. */
	#captureInput(sheet: SheetId, area: Area): Op[] {
		const index = this.#index(sheet);
		const cells: CellInput[] = [];
		const extent = this.extent(sheet);
		const lastRow = Math.min(area.row + area.rows - 1, extent.rows);
		const lastCol = Math.min(area.col + area.cols - 1, extent.cols);
		for (let row = area.row; row <= lastRow; row++) {
			for (let col = area.col; col <= lastCol; col++) {
				const text = this.#content(index, row, col);
				if (text !== "") cells.push([row, col, text]);
			}
		}
		return cells.length > 0 ? [{ t: "input", sheet, cells }] : [];
	}

	#captureSizes(sheet: SheetId, axis: Axis, from: number, to: number): Op[] {
		const runs: { from: number; to: number; px: number }[] = [];
		const index = this.#index(sheet);
		for (let position = from; position <= to; position++) {
			const px = Math.round(this.#fullSize(index, axis, position));
			const run = runs.at(-1);
			if (run?.px === px) run.to = position;
			else runs.push({ from: position, to: position, px });
		}
		return runs.map((run) => ({ t: "size", sheet, axis, ...run }));
	}

	/** The size a row or column has when it isn't hidden. */
	#fullSize(index: number, axis: Axis, position: number): number {
		const size = this.#size(index, axis, position);
		if (size > 0) return size;
		// The engine only tells while it is visible, so make it so for a moment.
		if (axis === "row") this.#model.setRowsHidden(index, position, position, false);
		else this.#model.setColumnsHidden(index, position, position, false);
		const full = this.#size(index, axis, position);
		this.#model.undo();
		return Math.max(full, 2);
	}

	/** Which of these rows or columns are hidden, as operations that bring that back. */
	#captureHidden(sheet: SheetId, axis: Axis, from: number, to: number, hidden: boolean): Op[] {
		const index = this.#index(sheet);
		const positions: number[] = [];
		for (let position = from; position <= to; position++) {
			if ((this.#size(index, axis, position) === 0) === hidden) positions.push(position);
		}
		return runsOf(positions).map(({ at, length }) => {
			return { t: "hide", sheet, axis, from: at, to: at + length - 1, hidden };
		});
	}

	#defineInvertible(op: NameOp): Op[] {
		const find = (name: string) =>
			this.names().find(
				(known) => known.scope === op.scope && known.name.toLowerCase() === name.toLowerCase(),
			);
		const known = find(op.name);
		const other = op.rename === undefined ? undefined : find(op.rename);
		this.#define(op);
		if (known) {
			const isRenamed = op.formula !== null && find(known.name)?.name !== known.name;
			return isRenamed && op.rename !== undefined
				? [{ ...op, name: op.rename, rename: known.name, formula: known.formula }]
				: [{ t: "name", ...known }];
		}
		if (op.formula === null) return [];
		if (other) return [{ t: "name", ...other }];
		const scope = op.scope === undefined ? {} : { scope: op.scope };
		return [{ t: "name", name: op.rename ?? op.name, ...scope, formula: null }];
	}

	/**
	 * Applies an operation that may restyle its cells on the way, as typing "$5" does, and
	 * returns what undoes that. `always` tells which cells to include in any case. So are
	 * those that look like links already: taking a new link off again takes that look, too.
	 */
	#applyRestyling(op: InputOp | LinkOp, always: (at: number) => boolean): PaintOp[] {
		const index = this.#index(op.sheet);
		const styles = op.cells.map(([row, col]) => this.#model.getOwnCellStyle(index, row, col));
		this.#applyOne(op);
		return op.cells
			.flatMap(([row, col], at): PaintOp[] => {
				const style = styles[at];
				if (!style) return [];
				const now = this.#model.getOwnCellStyle(index, row, col);
				const isSame = JSON.stringify(now) === JSON.stringify(style);
				if (isSame && !always(at) && !looksLinked(style)) return [];
				return [{ t: "paint", sheet: op.sheet, row, col, palette: [style], grid: [[0]] }];
			})
			.reverse();
	}

	#invertExtra(op: ExtraOp): Op[] {
		const before = this.extras(op.sheet);
		this.#applyOne(op);
		return invertExtra(before, op);
	}

	#applyOneInvertible(op: Op): Op[] {
		if (isExtraOp(op)) return this.#invertExtra(op);
		switch (op.t) {
			case "name":
				return this.#defineInvertible(op);
			case "settings": {
				const { settings } = this;
				this.#applyOne(op);
				return [{ t: "settings", settings }];
			}
			case "hide": {
				const { sheet, axis, from, to, hidden } = op;
				const inverse = this.#captureHidden(sheet, axis, from, to, !hidden);
				this.#applyOne(op);
				return inverse;
			}
			case "link": {
				const index = this.#index(op.sheet);
				const cells = op.cells.map(([row, col]): LinkInput => {
					const link = this.#model.getCellLink(index, row, col);
					return [row, col, link ? plainLink(link) : null];
				});
				// Attaching the link again gives the cell the look of one, which it may not have had.
				const paints = this.#applyRestyling(op, (at) => Boolean(cells[at]?.[2]));
				return [{ ...op, cells: cells.reverse() }, ...paints];
			}
			case "sort":
				return this.#sortInvertible(op);
			case "input": {
				const { sheet } = op;
				const index = this.#index(sheet);
				const before = op.cells.map(([row, col]) => {
					const link = this.#model.getCellLink(index, row, col);
					return { row, col, text: this.#content(index, row, col), link };
				});
				// Typing an address back in makes a link of it, wanted or not.
				const isUnlinked = (at: number) => {
					const cell = before[at];
					return cell !== undefined && !cell.link && isAddress(cell.text);
				};
				// So can typing the others here change how they look.
				const paints = this.#applyRestyling(op, (at) => {
					const cell = before[at];
					return isUnlinked(at) || Boolean(cell?.link || /^[=']/.test(cell?.text ?? ""));
				});
				const links = before.flatMap(({ row, col, link }, at): LinkInput[] => {
					if (link) return [[row, col, plainLink(link)]];
					return isUnlinked(at) || this.#model.getCellLink(index, row, col)
						? [[row, col, null]]
						: [];
				});
				// A cell can occur twice in one batch; its first value is the original.
				const cells = before.map(({ row, col, text }): CellInput => [row, col, text]).reverse();
				return [
					{ t: "input", sheet, cells },
					...(links.length > 0 ? [{ t: "link" as const, sheet, cells: links.reverse() }] : []),
					...paints,
				];
			}
			case "style": {
				const inverse = this.capturePaint(op.sheet, op.area);
				this.#applyOne(op);
				return [inverse];
			}
			case "paint": {
				const { row, col, grid } = op;
				const area = { row, col, rows: grid.length, cols: grid[0]?.length ?? 0 };
				const inverse = this.capturePaint(op.sheet, area);
				this.#applyOne(op);
				return [inverse];
			}
			case "border": {
				// Neighbouring cells share the edge, so they change as well.
				const row = Math.max(1, op.area.row - 1);
				const col = Math.max(1, op.area.col - 1);
				const inverse = this.capturePaint(op.sheet, {
					row,
					col,
					rows: Math.min(MAX_ROWS, op.area.row + op.area.rows) - row + 1,
					cols: Math.min(MAX_COLS, op.area.col + op.area.cols) - col + 1,
				});
				this.#applyOne(op);
				return [inverse];
			}
			case "insert":
				this.#applyOne(op);
				return [{ ...op, t: "remove" }];
			case "remove":
				return this.#removeInvertible(op);
			case "size": {
				const inverse = this.#captureSizes(op.sheet, op.axis, op.from, op.to);
				this.#applyOne(op);
				return inverse;
			}
			case "freeze": {
				const { rows, cols } = this.frozen(op.sheet);
				this.#applyOne(op);
				return [{ ...op, count: op.axis === "row" ? rows : cols }];
			}
			case "merge": {
				const { sheet, area } = op;
				const { row, col } = area;
				const inverse: Op[] = [
					{ t: "unmerge", sheet, area },
					// The first value moves here if it was somewhere else.
					{ t: "input", sheet, cells: [[row, col, this.content(sheet, row, col)]] },
					...this.#captureContents(sheet, area),
					this.capturePaint(sheet, area),
				];
				this.#applyOne(op);
				return inverse;
			}
			case "unmerge": {
				const { sheet } = op;
				const gone = this.merges(sheet).filter((area) => overlaps(area, op.area));
				// Merging empties the cells under it, and takes their links and looks.
				const covered = gone.flatMap((area) => [
					...this.#captureContents(sheet, area),
					this.capturePaint(sheet, area),
				]);
				this.#applyOne(op);
				return [...gone.map((area): Op => ({ t: "merge", sheet, area })), ...covered];
			}
			case "renameSheet": {
				const name = this.sheetName(op.sheet) ?? op.name;
				this.#applyOne(op);
				return [{ ...op, name }];
			}
			default:
				// Whole-sheet changes are confirmed in the UI rather than undone.
				this.#applyOne(op);
				return [];
		}
	}

	/** Names, links and other sheets' rules that lose what they refer to, as they are now. */
	#captureDamaged(op: RemoveOp, sheetName: string): Op[] {
		const names = this.names().filter(({ formula }) => !survives(`=${formula}`, "", op, sheetName));
		const { axis, at, count } = op;
		const others = this.#sheetList().flatMap(({ sheet_id, name }, index): Op[] => {
			const cells = this.#model.getLinks(index).flatMap((link): LinkInput[] => {
				if (link.dynamic || link.type !== "Internal") return [];
				const position = axis === "row" ? link.row : link.column;
				// Those in the removed cells come back with them.
				if (sheet_id === op.sheet && position >= at && position < at + count) return [];
				if (survives(`=${link.location}`, name, op, sheetName)) return [];
				return [[link.row, link.column, plainLink(link)]];
			});
			const { rules } = this.extras(sheet_id);
			const later = mapRules(rules, (formula) => cycle(formula, name, op, sheetName));
			return [
				...(cells.length > 0 ? [{ t: "link" as const, sheet: sheet_id, cells }] : []),
				...(sheet_id === op.sheet ? [] : repairRules(sheet_id, rules, later)),
			];
		});
		return [...names.map((known): Op => ({ t: "name", ...known })), ...others];
	}

	#removeInvertible(op: RemoveOp): Op[] {
		const { sheet, axis, at, count } = op;
		const last = at + count - 1;
		const extent = this.extent(sheet);
		const styledCols = Math.max(extent.cols, 26);
		const styledRows = Math.max(extent.rows, 200);
		const area: Area =
			axis === "row"
				? { row: at, col: 1, rows: count, cols: styledCols }
				: { row: 1, col: at, rows: styledRows, cols: count };
		const restore: Op[] = [
			...this.#captureContents(sheet, area),
			this.capturePaint(sheet, area),
			...this.#captureSizes(sheet, axis, at, last),
			...this.#captureHidden(sheet, axis, at, last, true),
		];
		const merges = this.merges(sheet).filter((merge) => {
			const start = axis === "row" ? merge.row : merge.col;
			const length = axis === "row" ? merge.rows : merge.cols;
			return start <= last && start + length - 1 >= at;
		});
		// Merging changes the links and borders under it, also in the rows that stay.
		const looks = merges.flatMap((merge): Op[] => {
			const cells = this.links(sheet, merge);
			const links: Op[] = cells.length > 0 ? [{ t: "link", sheet, cells }] : [];
			return [...links, this.capturePaint(sheet, merge)];
		});

		const sheetName = this.sheetName(sheet) ?? "";
		const repairs = [
			...repairExtras(this.extras(sheet), op, sheetName),
			...this.#captureDamaged(op, sheetName),
		];
		const formulas = this.#formulas();
		// Re-inserting shifts references back, but cannot revive ones that pointed
		// into the removed cells or regrow a range that lost an end.
		const damaged = formulas.filter((cell) => {
			const position = cell[axis];
			if (cell.sheet === sheet && position >= at && position <= last) return false;
			return !survives(cell.text, this.sheetName(cell.sheet) ?? "", op, sheetName);
		});
		const typed = Array.from(
			Map.groupBy(damaged, (cell) => cell.sheet),
			([id, cells]) =>
				this.#captureTyped(
					id,
					cells.map(({ row, col, text }) => [row, col, text]),
				),
		).flat();
		this.#remove(op, this.#index(sheet), formulas);

		return [
			{ t: "insert", sheet, axis, at, count },
			...merges.flatMap((merge): Op[] => [
				{ t: "unmerge", sheet, area: merge },
				{ t: "merge", sheet, area: merge },
			]),
			...looks,
			...restore,
			...typed,
			...repairs,
		];
	}
}
