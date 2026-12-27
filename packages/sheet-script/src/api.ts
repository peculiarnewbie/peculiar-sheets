import {
	type Area,
	areaName,
	type CellInput,
	type CellValue,
	cellName,
	columnNumber,
	MAX_COLS,
	MAX_ROWS,
	type Op,
	parseArea,
	type SheetId,
	type StylePath,
	wouldChange,
} from "@peculiarnewbie/sheet-core";
import type { Draft } from "./draft";

/**
 * What a cell holds. A date is a `Date` whose UTC parts are what the cell shows, an error is
 * its name, such as "#N/A", and an empty cell is null.
 */
export type Value = number | string | boolean | Date | null;

export interface Format {
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strike?: boolean;
	/** A color such as "#ff0000", or null for none. */
	color?: string | null;
	fill?: string | null;
	/** In points. */
	size?: number;
	/** Such as "0.00" or "yyyy-mm-dd". */
	numberFormat?: string;
	align?: "left" | "center" | "right";
}

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);

function valueOf(cell: CellValue): Value {
	switch (cell.kind) {
		case "empty":
			return null;
		case "number":
			return cell.number;
		case "date":
			// To the millisecond: days as a fraction are not exact.
			return new Date(EPOCH + Math.round(cell.number * DAY));
		case "boolean":
			return cell.text.toUpperCase() === "TRUE";
		default:
			return cell.text;
	}
}

function inputOf(value: Value, row: number, col: number): CellInput {
	if (value === null || value === undefined) return [row, col, ""];
	if (typeof value === "string") return [row, col, wouldChange(value) ? `'${value}` : value];
	if (typeof value === "boolean") return [row, col, value ? "TRUE" : "FALSE"];
	if (typeof value === "number" && Number.isFinite(value)) return [row, col, String(value)];
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		const days = (value.getTime() - EPOCH) / DAY;
		return [row, col, String(days), Number.isInteger(days) ? "yyyy-mm-dd" : "yyyy-mm-dd hh:mm:ss"];
	}
	const what = typeof value === "object" ? "an object" : String(value);
	throw new Error(
		`${cellName({ row, col })} can't hold ${what}. Write a number, a text, true or false, a Date or null.`,
	);
}

/** A block of cells. It stays where it is when rows are inserted above it. */
export class Range {
	readonly #draft: Draft;
	readonly #sheet: SheetId;
	readonly #area: Area;

	constructor(draft: Draft, sheet: SheetId, area: Area) {
		this.#draft = draft;
		this.#sheet = sheet;
		this.#area = area;
	}

	get address(): string {
		return areaName(this.#area);
	}
	get rows(): number {
		return this.#area.rows;
	}
	get columns(): number {
		return this.#area.cols;
	}

	/** What the cells hold, row by row. Formulas give their results. */
	get values(): Value[][] {
		const rows = this.#draft.book.values(this.#sheet, this.#area);
		return rows.map((row) => row.map(valueOf));
	}
	/** Writes exactly these values: the text "=A1" stays a text. */
	set values(values: Value[][]) {
		this.#write(values, inputOf);
	}

	/** What the first cell holds. */
	get value(): Value {
		const { row, col } = this.#area;
		return (
			new Range(this.#draft, this.#sheet, { row, col, rows: 1, cols: 1 }).values[0]?.[0] ?? null
		);
	}
	/** Writes one value into every cell. */
	set value(value: Value) {
		this.#fill(value, inputOf);
	}

	/** What was typed into the cells: formulas, or else their contents. */
	get formulas(): string[][] {
		const { book } = this.#draft;
		return this.#map((row, col) => book.content(this.#sheet, row, col));
	}
	/** Writes as if somebody typed it: "=A1" is a formula and "7" a number. */
	set formulas(formulas: string[][]) {
		this.#write(formulas, (text, row, col) => [row, col, String(text)]);
	}
	get formula(): string {
		return this.#draft.book.content(this.#sheet, this.#area.row, this.#area.col);
	}
	/** Types this into every cell. References are the same in all of them. */
	set formula(formula: string) {
		this.#fill(formula, (text, row, col) => [row, col, String(text)]);
	}

	/** What the cells show. */
	get texts(): string[][] {
		const { book } = this.#draft;
		return this.#map((row, col) => book.displayText(this.#sheet, row, col));
	}

	/** Empties the cells. They keep their formatting. */
	clear(): void {
		this.value = null;
	}

	format(format: Format): void {
		const flag = (value: boolean | undefined) => (value === undefined ? undefined : String(value));
		const values: Partial<Record<StylePath, string | null | undefined>> = {
			"font.b": flag(format.bold),
			"font.i": flag(format.italic),
			"font.u": flag(format.underline),
			"font.strike": flag(format.strike),
			"font.color": format.color,
			"font.size": format.size === undefined ? undefined : String(format.size),
			"fill.color": format.fill,
			num_fmt: format.numberFormat,
			"alignment.horizontal": format.align,
		};
		for (const [path, value] of Object.entries(values)) {
			if (value === undefined) continue;
			this.#draft.add({
				t: "style",
				sheet: this.#sheet,
				area: this.#area,
				path: path as StylePath,
				value: value ?? "",
			});
		}
	}

	#map<T>(read: (row: number, col: number) => T): T[][] {
		const { row, col, rows, cols } = this.#area;
		return Array.from({ length: rows }, (_, r) =>
			Array.from({ length: cols }, (_, c) => read(row + r, col + c)),
		);
	}

	#fill<T>(value: T, input: (value: T, row: number, col: number) => CellInput): void {
		const cells = this.#map((row, col) => input(value, row, col)).flat();
		this.#draft.add({ t: "input", sheet: this.#sheet, cells });
	}

	#write<T>(values: T[][], input: (value: T, row: number, col: number) => CellInput): void {
		const { row, col, rows, cols } = this.#area;
		if (!Array.isArray(values) || !values.every(Array.isArray)) {
			throw new Error(`${this.address} takes rows of values, such as [[1, 2], [3, 4]].`);
		}
		const width = values[0]?.length ?? 0;
		const isEven = values.every((line) => line.length === width);
		// From a single cell, a table can extend as far as it needs.
		const fits = rows * cols === 1 || (values.length === rows && width === cols);
		if (!isEven || !fits) {
			const given = isEven ? `${values.length} rows of ${width}` : "rows of different lengths";
			throw new Error(`${this.address} has ${rows} rows of ${cols} cells, but got ${given}.`);
		}
		const cells = values.flatMap((line, r) =>
			line.map((value, c) => input(value, row + r, col + c)),
		);
		if (cells.length > 0) this.#draft.add({ t: "input", sheet: this.#sheet, cells });
	}
}

export class Sheet {
	readonly #draft: Draft;
	readonly #id: SheetId;

	constructor(draft: Draft, id: SheetId) {
		this.#draft = draft;
		this.#id = id;
	}

	get name(): string {
		return this.#draft.book.sheetName(this.#id) ?? "";
	}

	/** Cells such as "B2", "A1:C9", "A:C" or "2:5". Whole columns end with the last row in use. */
	range(address: string): Range {
		return new Range(this.#draft, this.#id, this.#area(address));
	}

	/** Everything from A1 to the last row and column in use. */
	used(): Range {
		const { rows, cols } = this.#draft.book.used(this.#id);
		const area = { row: 1, col: 1, rows: Math.max(rows, 1), cols: Math.max(cols, 1) };
		return new Range(this.#draft, this.#id, area);
	}

	/** Writes rows below the last one in use. */
	append(rows: Value[][]): void {
		const { rows: last } = this.#draft.book.used(this.#id);
		this.range(cellName({ row: last + 1, col: 1 })).values = rows;
	}

	/** Inserts empty rows above this one. */
	insertRows(row: number, count = 1): void {
		this.#restructure("insert", "row", row, count);
	}
	deleteRows(row: number, count = 1): void {
		this.#restructure("remove", "row", row, count);
	}
	/** Inserts empty columns before this one, such as "C". */
	insertColumns(column: string, count = 1): void {
		this.#restructure("insert", "col", columnNumber(column), count);
	}
	deleteColumns(column: string, count = 1): void {
		this.#restructure("remove", "col", columnNumber(column), count);
	}

	#restructure(t: "insert" | "remove", axis: "row" | "col", at: number, count: number): void {
		this.#draft.add({ t, sheet: this.#id, axis, at, count } as Op);
	}

	#area(address: string): Area {
		const area = parseArea(address);
		if (area) return area;
		const used = this.#draft.book.used(this.#id);
		const columns = /^\s*([A-Za-z]{1,3}):([A-Za-z]{1,3})\s*$/.exec(address);
		if (columns?.[1] && columns[2]) {
			const [from, to] = between(columnNumber(columns[1]), columnNumber(columns[2]));
			if (to <= MAX_COLS) {
				return { row: 1, col: from, rows: Math.max(used.rows, 1), cols: to - from + 1 };
			}
		}
		const rows = /^\s*(\d{1,7}):(\d{1,7})\s*$/.exec(address);
		if (rows) {
			const [from, to] = between(Number(rows[1]), Number(rows[2]));
			if (from >= 1 && to <= MAX_ROWS) {
				return { row: from, col: 1, rows: to - from + 1, cols: Math.max(used.cols, 1) };
			}
		}
		throw new Error(`"${address}" is not a range. Write cells like B2, A1:C9, A:C or 2:5.`);
	}
}

const between = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];

/** The document, as scripts see it. */
export class Spreadsheet {
	readonly #draft: Draft;

	constructor(draft: Draft) {
		this.#draft = draft;
	}

	get sheets(): Sheet[] {
		return this.#draft.book.sheets().map(({ id }) => new Sheet(this.#draft, id));
	}

	/** The sheet with this name, or the first one. */
	sheet(name?: string): Sheet {
		const sheets = this.#draft.book.sheets();
		const found = name === undefined ? sheets[0] : sheets.find((sheet) => sheet.name === name);
		if (!found) {
			const names = sheets.map((sheet) => `"${sheet.name}"`).join(", ");
			throw new Error(`There is no sheet "${name}". There is ${names}.`);
		}
		return new Sheet(this.#draft, found.id);
	}

	/** Cells of the first sheet, or of the one that is named, as in "Sheet2!A1:B9". */
	range(address: string): Range {
		const bang = address.lastIndexOf("!");
		if (bang < 0) return this.sheet().range(address);
		const name = address.slice(0, bang);
		const isQuoted = name.length > 1 && name.startsWith("'") && name.endsWith("'");
		const plain = isQuoted ? name.slice(1, -1).replaceAll("''", "'") : name;
		return this.sheet(plain).range(address.slice(bang + 1));
	}
}
