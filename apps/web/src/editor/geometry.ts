import type { Area, CellRef } from "@peculiarnewbie/sheet-core";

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
