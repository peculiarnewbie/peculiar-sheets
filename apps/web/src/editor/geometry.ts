import {
	type Area,
	axisLimit,
	type CellRef,
	cellName,
	columnNumber,
} from "@peculiarnewbie/sheet-core";

/** Pixel positions along one axis. Positions are 1-based, like A1 rows. */
export class AxisLayout {
	readonly #ends: Float64Array;

	constructor(
		readonly count: number,
		size: (position: number) => number,
	) {
		this.#ends = new Float64Array(count + 1);
		let total = 0;
		for (let position = 1; position <= count; position++) {
			total += Math.round(size(position));
			this.#ends[position] = total;
		}
	}
	get total(): number {
		return this.#ends[this.count] ?? 0;
	}
	start(position: number): number {
		return this.#ends[Math.min(Math.max(position - 1, 0), this.count)] ?? 0;
	}
	end(position: number): number {
		return this.start(position + 1);
	}
	isHidden(position: number): boolean {
		return position <= this.count && this.end(position) === this.start(position);
	}
	/** The position whose cell covers this pixel, clamped to the sheet. */
	at(pixel: number): number {
		let low = 1;
		let high = this.count;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (this.end(middle) > pixel) high = middle;
			else low = middle + 1;
		}
		return low;
	}
}

export interface Selection {
	/** The active cell: where typing goes. */
	anchor: CellRef;
	/** The opposite corner. */
	focus: CellRef;
}

export interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function areaBetween(a: CellRef, b: CellRef): Area {
	const row = Math.min(a.row, b.row);
	const col = Math.min(a.col, b.col);
	return { row, col, rows: Math.abs(a.row - b.row) + 1, cols: Math.abs(a.col - b.col) + 1 };
}

/** An area as it is written in formulas: "B2", or "A1:C9". */
export function areaName({ row, col, rows, cols }: Area): string {
	const first = cellName({ row, col });
	return rows * cols === 1
		? first
		: `${first}:${cellName({ row: row + rows - 1, col: col + cols - 1 })}`;
}

/** Reads "B20" or "A1:C9", with or without dollar signs. */
export function parseArea(text: string): Area | undefined {
	const corners = text.split(":").map((part): CellRef | undefined => {
		const match = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(part);
		if (!match?.[1] || !match[2]) return undefined;
		return {
			row: Math.min(Math.max(1, Number(match[2])), axisLimit("row")),
			col: Math.min(columnNumber(match[1]), axisLimit("col")),
		};
	});
	const [from, to = from] = corners;
	return from && to && corners.length <= 2 ? areaBetween(from, to) : undefined;
}

export function contains(area: Area, cell: CellRef): boolean {
	return (
		cell.row >= area.row &&
		cell.row < area.row + area.rows &&
		cell.col >= area.col &&
		cell.col < area.col + area.cols
	);
}

/** Tells which cells of an area lie under a merged one, where nothing can be written. */
export function coveredCells(area: Area, merges: readonly Area[]): (cell: CellRef) => boolean {
	const covered = new Set<string>();
	const key = ({ row, col }: CellRef) => `${row},${col}`;
	for (const merge of merges) {
		const bottom = Math.min(merge.row + merge.rows, area.row + area.rows);
		const right = Math.min(merge.col + merge.cols, area.col + area.cols);
		for (let row = Math.max(merge.row, area.row); row < bottom; row++) {
			for (let col = Math.max(merge.col, area.col); col < right; col++) {
				if (row !== merge.row || col !== merge.col) covered.add(key({ row, col }));
			}
		}
	}
	return (cell) => covered.size > 0 && covered.has(key(cell));
}

export function areaRect(area: Area, rows: AxisLayout, cols: AxisLayout): Rect {
	const left = cols.start(area.col);
	const top = rows.start(area.row);
	return {
		left,
		top,
		width: cols.end(area.col + area.cols - 1) - left,
		height: rows.end(area.row + area.rows - 1) - top,
	};
}

/** Grow an area until it cuts through no merged cell. */
export function includeMerges(area: Area, merges: readonly Area[]): Area {
	let result = area;
	for (let changed = true; changed; ) {
		changed = false;
		for (const merge of merges) {
			const row = Math.min(result.row, merge.row);
			const col = Math.min(result.col, merge.col);
			const rows = Math.max(result.row + result.rows, merge.row + merge.rows) - row;
			const cols = Math.max(result.col + result.cols, merge.col + merge.cols) - col;
			const touches =
				merge.row < result.row + result.rows &&
				result.row < merge.row + merge.rows &&
				merge.col < result.col + result.cols &&
				result.col < merge.col + merge.cols;
			if (touches && (rows !== result.rows || cols !== result.cols)) {
				result = { row, col, rows, cols };
				changed = true;
			}
		}
	}
	return result;
}
