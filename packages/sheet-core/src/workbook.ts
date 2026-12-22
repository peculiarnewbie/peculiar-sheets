import {
	BorderStyle,
	BorderType,
	type CellStyle,
	type ClipboardCell,
	type ExtendedCellStyle,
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
	type SheetExtras,
	shiftExtras,
} from "./extras";
import { findHiddenRows } from "./filter";
import {
	type Area,
	type Axis,
	type CellInput,
	type ExtraOp,
	isExtraOp,
	MAX_COLS,
	MAX_ROWS,
	type Op,
	type PaintOp,
	type RemoveOp,
	type SheetId,
	type SortOp,
} from "./ops";
import { offsetFormula, shiftFormula } from "./refs";
import { overlaps } from "./shift";
import { cellAfterSort, destinations } from "./sort";
import { describeMoment, readTyped, shownParts, wouldChange } from "./typed";
import { formatUnit, resultUnit } from "./units";

/** Largest row and column that has ever held content, per sheet. */
export type Extents = Record<SheetId, { rows: number; cols: number }>;

export interface WorkbookSnapshot {
	bytes: Uint8Array;
	extents: Extents;
	extras?: Extras;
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

export interface CellView {
	text: string;
	kind: "empty" | "number" | "text" | "boolean" | "error";
	style: ExtendedCellStyle;
}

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

interface FormulaCell {
	sheet: SheetId;
	row: number;
	col: number;
	text: string;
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

	private constructor(
		model: Model,
		{ extents, extras = {} }: Omit<WorkbookSnapshot, "bytes">,
		{ evaluate = true, timeZone }: WorkbookOptions,
	) {
		this.#model = model;
		this.#extras = new Map(Object.entries(extras).map(([id, held]) => [Number(id), held]));
		this.#evaluates = evaluate;
		this.#extents = new Map(Object.entries(extents).map(([id, size]) => [Number(id), { ...size }]));
		// Evaluation runs once per batch in `apply`, not once per cell.
		model.pauseEvaluation();
		if (evaluate) {
			try {
				model.setTimezone(timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
			} catch (cause) {
				console.warn("Unknown time zone, so TODAY() and NOW() are in UTC", cause);
			}
		}
		this.#evaluate();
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

	snapshot(): WorkbookSnapshot {
		return {
			bytes: this.#model.toBytes(),
			extents: Object.fromEntries(this.#extents),
			extras: Object.fromEntries(this.#extras),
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

	/** The sheet's filter, charts and comments. */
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
		const exact = Number(this.#content(index, row, col) || Number.NaN);
		return Number.isNaN(exact) || !Number.isNaN(Number(shown)) ? shown : describeMoment(exact);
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
						const shown = Number(model.getFormattedCellValue(index, row, col));
						value.number = Number(shown.toPrecision(14));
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

	style(sheet: SheetId, row: number, col: number): CellStyle {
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

	size(sheet: SheetId, axis: Axis, position: number): number {
		const index = this.#index(sheet);
		return axis === "row"
			? this.#model.getRowHeight(index, position)
			: this.#model.getColumnWidth(index, position);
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
		if (!ops.every(isExtraOp)) this.#evaluate();
		else if (ops.some((op) => op.t === "filter")) {
			this.#hidden.clear();
			this.#evaluateFilters();
		}
	}

	#evaluate(): void {
		this.#used.clear();
		this.#hidden.clear();
		if (this.#evaluates) this.#model.evaluate();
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
		const index = this.#index(op.sheet);
		if (isExtraOp(op)) {
			this.#extras.set(op.sheet, applyExtra(this.extras(op.sheet), op));
			return;
		}
		switch (op.t) {
			case "input": {
				const extent = { ...this.extent(op.sheet) };
				for (const [row, col, text] of op.cells) {
					this.#type(index, row, col, text);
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
				const width = op.grid[0]?.length ?? 0;
				model.setSelectedSheet(index);
				model.setSelectedCell(op.row, op.col);
				model.setSelectedRange(op.row, op.col, op.row + op.grid.length - 1, op.col + width - 1);
				model.onPasteStyles(
					op.grid.map((cells) =>
						cells.map((entry) => {
							const style = op.palette[entry];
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
				this.#extras.set(op.sheet, shiftExtras(this.extras(op.sheet), op));
				return;
			}
			case "remove":
				this.#remove(op, index, this.#formulas());
				return;
			case "size":
				if (op.axis === "row") model.setRowsHeight(index, op.from, op.to, op.px);
				else model.setColumnsWidth(index, op.from, op.to, op.px);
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
					for (const [row, col] of rest) model.setUserInput(index, row, col, "");
					if (first && (first[0] !== op.area.row || first[1] !== op.area.col)) {
						model.setUserInput(index, first[0], first[1], "");
						this.#type(index, op.area.row, op.area.col, first[2]);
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
				}
				break;
			}
			case "renameSheet":
				model.renameSheet(index, op.name);
				break;
			case "moveSheet":
				model.moveSheet(index, Math.min(op.to, this.#sheetList().length - 1));
				break;
		}
		this.#sheets = undefined;
	}

	#type(index: number, row: number, col: number, text: string): void {
		const typed = readTyped(text);
		if (!typed || typed.known) {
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
		this.#extras.set(op.sheet, shiftExtras(this.extras(op.sheet), op));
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
		// Typing can change formats, so these come last.
		const plain = JSON.stringify(styles.grid[0]);
		if (styles.palette.length > 1 && styles.grid.some((cells) => JSON.stringify(cells) !== plain)) {
			this.#applyOne({ ...styles, grid: order.map((source) => styles.grid[source] ?? []) });
		} else this.#applyOne(styles);
		const places = destinations(order);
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
		this.#applyOne(op);
		return [
			{ ...op, order: destinations(order) },
			...(repairs.length > 0 ? [{ t: "input" as const, sheet, cells: repairs }] : []),
		];
	}

	/** Whether cells may show more than their own style. */
	#hasRules(index: number): boolean {
		return this.#model.getConditionalFormattingList(index).length > 0;
	}

	/** Reads the styles cells have themselves, without what conditional formatting adds. */
	#ownStyles(index: number, area: Area): (row: number, col: number) => CellStyle {
		const model = this.#model;
		if (!this.#hasRules(index)) {
			return (row, col) => model.getCellStyle(index, row, col).style;
		}
		// Only the engine's clipboard gives them out, and it stops at the sheet's last
		// cell. So put one behind the area for a moment.
		const last = { row: area.row + area.rows - 1, col: area.col + area.cols - 1 };
		const behind = {
			row: Math.min(MAX_ROWS, last.row + 1),
			col: Math.min(MAX_COLS, last.col + 1),
			rows: 1,
			cols: 1,
		};
		model.updateRangeStyle(engineArea(index, behind), "font.b", "true");
		model.setSelectedSheet(index);
		model.setSelectedCell(area.row, area.col);
		model.setSelectedRange(area.row, area.col, last.row, last.col);
		const copied: Map<number, Map<number, ClipboardCell>> = model.copyToClipboard().data;
		model.undo();
		model.flushSendQueue();
		return (row, col) => {
			const style = copied.get(row)?.get(col)?.style;
			if (!style) throw new Error(`The engine did not copy row ${row}, column ${col}`);
			return style;
		};
	}

	/** Current styles of a block, as an operation that restores them. */
	capturePaint(sheet: SheetId, area: Area): PaintOp {
		const styleOf = this.#ownStyles(this.#index(sheet), area);
		const palette: CellStyle[] = [];
		const known = new Map<string, number>();
		const grid = Array.from({ length: area.rows }, (_, r) =>
			Array.from({ length: area.cols }, (_, c) => {
				const style = styleOf(area.row + r, area.col + c);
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

	/** The style of each of these cells, as operations that restore them. */
	#capturePaints(sheet: SheetId, cells: readonly CellInput[]): PaintOp[] {
		const captured: PaintOp[] = [];
		for (let from = 0; from < cells.length; ) {
			// Cells next to each other are read together; far apart, that would read too much.
			let block: Area | undefined;
			let to = from;
			for (; to < cells.length; to++) {
				const [row, col] = cells[to] ?? [1, 1];
				const top = Math.min(block?.row ?? row, row);
				const left = Math.min(block?.col ?? col, col);
				const rows = Math.max(block ? block.row + block.rows : 0, row + 1) - top;
				const cols = Math.max(block ? block.col + block.cols : 0, col + 1) - left;
				if (block && rows * cols > 4 * (to - from) + 1_000) break;
				block = { row: top, col: left, rows, cols };
			}
			if (!block) break;
			const { row: top, col: left } = block;
			const { palette, grid } = this.capturePaint(sheet, block);
			for (const [row, col] of cells.slice(from, to)) {
				const style = palette[grid[row - top]?.[col - left] ?? 0];
				if (style) captured.push({ t: "paint", sheet, row, col, palette: [style], grid: [[0]] });
			}
			from = to;
		}
		return captured;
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
		for (let position = from; position <= to; position++) {
			const px = Math.round(this.size(sheet, axis, position));
			const run = runs.at(-1);
			if (run?.px === px) run.to = position;
			else runs.push({ from: position, to: position, px });
		}
		return runs.map((run) => ({ t: "size", sheet, axis, ...run }));
	}

	#invertExtra(op: ExtraOp): Op[] {
		const before = this.extras(op.sheet);
		this.#applyOne(op);
		return invertExtra(before, op);
	}

	#applyOneInvertible(op: Op): Op[] {
		if (isExtraOp(op)) return this.#invertExtra(op);
		switch (op.t) {
			case "sort":
				return this.#sortInvertible(op);
			case "input": {
				const index = this.#index(op.sheet);
				const shown = (row: number, col: number) =>
					JSON.stringify(this.#model.getCellStyle(index, row, col).style);
				const own = this.#hasRules(index) ? this.#capturePaints(op.sheet, op.cells) : undefined;
				const before = op.cells.map(([row, col]) => ({
					row,
					col,
					text: this.#content(index, row, col),
					style: shown(row, col),
				}));
				this.#applyOne(op);
				// Typing "$5" also sets a number format, so undo has to restore that too.
				const restyle = before.flatMap(({ row, col, style }, at): Op[] =>
					shown(row, col) === style
						? []
						: [
								own?.[at] ?? {
									t: "paint",
									sheet: op.sheet,
									row,
									col,
									palette: [JSON.parse(style)],
									grid: [[0]],
								},
							],
				);
				// A cell can occur twice in one batch; its first value is the original.
				const cells = before.map(({ row, col, text }): CellInput => [row, col, text]).reverse();
				return [{ t: "input", sheet: op.sheet, cells }, ...restyle.reverse()];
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
				const inverse: Op[] = [
					{ t: "unmerge", sheet: op.sheet, area: op.area },
					this.capturePaint(op.sheet, op.area),
					...this.#captureInput(op.sheet, op.area),
				];
				this.#applyOne(op);
				return inverse;
			}
			case "unmerge": {
				const before = this.merges(op.sheet);
				this.#applyOne(op);
				const after = new Set(this.merges(op.sheet).map((area) => JSON.stringify(area)));
				return before
					.filter((area) => !after.has(JSON.stringify(area)))
					.map((area) => ({ t: "merge", sheet: op.sheet, area }));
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
			this.capturePaint(sheet, area),
			...this.#captureInput(sheet, area),
			...this.#captureSizes(sheet, axis, at, last),
		];
		const merges = this.merges(sheet).filter((merge) => {
			const start = axis === "row" ? merge.row : merge.col;
			const length = axis === "row" ? merge.rows : merge.cols;
			return start <= last && start + length - 1 >= at;
		});

		const repairs = repairExtras(this.extras(sheet), op);
		const sheetName = this.sheetName(sheet) ?? "";
		const formulas = this.#formulas();
		// Re-inserting shifts references back, but cannot revive ones that pointed
		// into the removed cells or regrow a range that lost an end.
		const damaged = formulas.filter((cell) => {
			const position = cell[axis];
			if (cell.sheet === sheet && position >= at && position <= last) return false;
			const host = this.sheetName(cell.sheet) ?? "";
			const change = { axis, at, count, sheetName };
			const removed = shiftFormula(cell.text, host, { ...change, kind: "remove" });
			if (removed.text === cell.text) return false;
			return shiftFormula(removed.text, host, { ...change, kind: "insert" }).text !== cell.text;
		});
		this.#remove(op, this.#index(sheet), formulas);

		const bySheet = Map.groupBy(damaged, (cell) => cell.sheet);
		return [
			{ t: "insert", sheet, axis, at, count },
			...merges.flatMap((merge): Op[] => [
				{ t: "unmerge", sheet, area: merge },
				{ t: "merge", sheet, area: merge },
			]),
			...restore,
			...[...bySheet].map(
				([id, cells]): Op => ({
					t: "input",
					sheet: id,
					cells: cells.map(({ row, col, text }): CellInput => [row, col, text]),
				}),
			),
			...repairs,
		];
	}
}
