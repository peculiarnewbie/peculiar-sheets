import {
	BorderStyle,
	BorderType,
	type CellStyle,
	type ExtendedCellStyle,
	Model,
	type WorksheetProperties,
} from "@ironcalc/wasm";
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

/** Largest row and column that has ever held content, per sheet. */
export type Extents = Record<SheetId, { rows: number; cols: number }>;

export interface WorkbookSnapshot {
	bytes: Uint8Array;
	extents: Extents;
	extras?: Extras;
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
/** A format with a day, month, year, hour or second outside of quotes and brackets. */
const isDateFormat = (format: string) =>
	/[dmyhs]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|\\.|general/gi, ""));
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
	#sheets: WorksheetProperties[] | undefined;

	private constructor(
		model: Model,
		{ extents, extras = {} }: Omit<WorkbookSnapshot, "bytes">,
		evaluates: boolean,
	) {
		this.#model = model;
		this.#extras = new Map(Object.entries(extras).map(([id, held]) => [Number(id), held]));
		this.#evaluates = evaluates;
		this.#extents = new Map(Object.entries(extents).map(([id, size]) => [Number(id), { ...size }]));
		// Evaluation runs once per batch in `apply`, not once per cell.
		model.pauseEvaluation();
		this.#evaluate();
	}

	static create(name: string, options: { evaluate?: boolean } = {}): Workbook {
		const model = new Model(name, "en", "UTC", LANGUAGE);
		return new Workbook(model, { extents: {} }, options.evaluate ?? true);
	}

	static load(snapshot: WorkbookSnapshot, options: { evaluate?: boolean } = {}): Workbook {
		const model = Model.fromBytes(snapshot.bytes, LANGUAGE);
		return new Workbook(model, snapshot, options.evaluate ?? true);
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

	extent(sheet: SheetId): { rows: number; cols: number } {
		return this.#extents.get(sheet) ?? { rows: 0, cols: 0 };
	}

	/** The sheet's filter, charts and comments. */
	extras(sheet: SheetId): SheetExtras {
		return this.#extras.get(sheet) ?? NO_EXTRAS;
	}

	content(sheet: SheetId, row: number, col: number): string {
		return this.#model.getCellContent(this.#index(sheet), row, col);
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
		return isDateFormat(this.#model.getCellStyle(index, row, col).style.num_fmt);
	}

	style(sheet: SheetId, row: number, col: number): CellStyle {
		return this.#model.getCellStyle(this.#index(sheet), row, col).style;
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

	/** Contents of every non-empty cell, column by column. */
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
			if (!ops.every(isExtraOp)) this.#evaluate();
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
			if (!ops.every(isExtraOp)) this.#evaluate();
		}
		return inverse.reverse().flat();
	}

	#evaluate(): void {
		if (this.#evaluates) this.#model.evaluate();
		// The engine queues diffs for its own sync protocol, which is not used here.
		this.#model.flushSendQueue();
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
					model.setUserInput(index, row, col, text);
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
						model.setUserInput(index, op.area.row, op.area.col, first[2]);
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
			this.#model.setUserInput(this.#index(cell.sheet), cell.row, cell.col, cell.text);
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
			Array.from({ length: cols }, (_, c) => this.#model.getCellContent(index, row + r, col + c)),
		);
		const extent = { ...this.extent(sheet) };
		order.forEach((source, target) => {
			if (source === target) return;
			contents[source]?.forEach((text, c) => {
				if (text === "" && contents[target]?.[c] === "") return;
				const moved = offsetFormula(text, target - source, 0);
				this.#model.setUserInput(index, row + target, col + c, moved);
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

	/** Current styles of a block, as an operation that restores them. */
	capturePaint(sheet: SheetId, area: Area): PaintOp {
		const index = this.#index(sheet);
		const palette: CellStyle[] = [];
		const known = new Map<string, number>();
		const grid = Array.from({ length: area.rows }, (_, r) =>
			Array.from({ length: area.cols }, (_, c) => {
				const { style } = this.#model.getCellStyle(index, area.row + r, area.col + c);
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

	/** Contents of a block, as an operation that types them back in. */
	#captureInput(sheet: SheetId, area: Area): Op[] {
		const index = this.#index(sheet);
		const cells: CellInput[] = [];
		const extent = this.extent(sheet);
		const lastRow = Math.min(area.row + area.rows - 1, extent.rows);
		const lastCol = Math.min(area.col + area.cols - 1, extent.cols);
		for (let row = area.row; row <= lastRow; row++) {
			for (let col = area.col; col <= lastCol; col++) {
				const text = this.#model.getCellContent(index, row, col);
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
				const before = op.cells.map(([row, col]) => ({
					row,
					col,
					text: this.#model.getCellContent(index, row, col),
					style: this.#model.getCellStyle(index, row, col).style,
				}));
				this.#applyOne(op);
				// Typing "$5" also sets a number format, so undo has to restore that too.
				const restyle = before.flatMap(({ row, col, style }): Op[] =>
					JSON.stringify(this.#model.getCellStyle(index, row, col).style) === JSON.stringify(style)
						? []
						: [{ t: "paint", sheet: op.sheet, row, col, palette: [style], grid: [[0]] }],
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
