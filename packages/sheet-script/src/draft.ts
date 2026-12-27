import {
	cellName,
	type Op,
	type SheetId,
	sheetPrefix,
	type Workbook,
} from "@peculiarnewbie/sheet-core";

/** How many written cells to list. */
const MAX_LISTED = 200;

export interface Changes {
	/** How many cells were written. */
	count: number;
	/** The first of them, and what was typed in there before and after. */
	cells: { cell: string; before: string; after: string }[];
}

/** Adds an operation. Cells written one after the other become a single one. */
function append(ops: Op[], op: Op): void {
	const last = ops.at(-1);
	if (op.t !== "input") ops.push(op);
	else if (last?.t === "input" && last.sheet === op.sheet) {
		for (const cell of op.cells) last.cells.push(cell);
	} else ops.push({ ...op, cells: [...op.cells] });
}

/**
 * A script's own copy of a document, and the operations it has made so far. They reach the
 * copy when something is read next, so writing many cells one by one calculates only once.
 */
export class Draft {
	readonly ops: Op[] = [];
	readonly changes: Changes = { count: 0, cells: [] };
	readonly #book: Workbook;
	#waiting: Op[] = [];

	constructor(book: Workbook) {
		this.#book = book;
	}

	/** The copy, with everything the script has done. */
	get book(): Workbook {
		const waiting = this.#waiting;
		if (waiting.length === 0) return this.#book;
		this.#waiting = [];
		for (const op of waiting) if (op.t === "input") this.#note(op.sheet, op.cells);
		this.#book.apply(waiting);
		return this.#book;
	}

	add(op: Op): void {
		// Changes in the order of rows give later cells another name, so note those before it.
		if (op.t !== "input" && this.#waiting.length > 0) void this.book;
		append(this.ops, op);
		append(this.#waiting, op);
	}

	#note(sheet: SheetId, cells: readonly (readonly [number, number, string, string?])[]): void {
		const { changes } = this;
		changes.count += cells.length;
		const prefix = sheetPrefix(this.#book.sheetName(sheet) ?? "");
		for (const [row, col, after] of cells.slice(0, MAX_LISTED - changes.cells.length)) {
			const before = this.#book.content(sheet, row, col);
			changes.cells.push({ cell: prefix + cellName({ row, col }), before, after });
		}
	}
}
