import type { Area, CellValue, Locale } from "@peculiarnewbie/sheet-core";
import { type Accessor, createEffect, createSignal } from "solid-js";
import { usedPart } from "./clipboard";
import type { Controller } from "./controller";

/** Cells read at once. Larger selections are added up in steps, so the page stays usable. */
const STEP_CELLS = 5_000;
const DELAY = 60;

export class Summary {
	/** Cells that are not blank. */
	count = 0;
	numbers = 0;
	sum = 0;
	min = Number.POSITIVE_INFINITY;
	max = Number.NEGATIVE_INFINITY;

	add(rows: readonly (readonly CellValue[])[]): void {
		for (const value of rows.flat()) {
			if (value.kind !== "empty") this.count += 1;
			// Adding up dates means nothing to anybody.
			if (value.kind !== "number") continue;
			this.numbers += 1;
			this.sum += value.number;
			this.min = Math.min(this.min, value.number);
			this.max = Math.max(this.max, value.number);
		}
	}
	get average(): number {
		return this.sum / this.numbers;
	}
}

/** Rounded so that 0.1 + 0.2 reads 0.3. */
export function formatNumber(value: number, { id, decimal }: Locale): string {
	const rounded = Number(value.toPrecision(12));
	const size = Math.abs(rounded);
	if (size !== 0 && (size < 1e-4 || size >= 1e15)) {
		return String(Number(value.toPrecision(6))).replace(".", decimal);
	}
	return rounded.toLocaleString(id, { maximumFractionDigits: size < 1 ? 6 : 4 });
}

/** What the selected cells add up to; undefined while a single cell is selected. */
export function createSummary(c: Controller): Accessor<Summary | undefined> {
	const [summary, setSummary] = createSignal<Summary | undefined>(undefined);
	createEffect(
		() => {
			c.session.version();
			return { sheet: c.sheet(), areas: c.visibleAreas() };
		},
		({ sheet, areas }) => {
			if (areas.length === 1 && areas[0]?.rows === 1 && areas[0].cols === 1) {
				setSummary(undefined);
				return;
			}
			const book = c.session.book();
			const result = new Summary();
			const pending: Area[] = areas.map((area) => usedPart(book, sheet, area)).reverse();
			const step = () => {
				let budget = STEP_CELLS;
				while (budget > 0) {
					const area = pending.pop();
					if (!area) {
						setSummary(result);
						return;
					}
					const rows = Math.min(area.rows, Math.max(1, Math.floor(budget / area.cols)));
					result.add(book.values(sheet, { ...area, rows }));
					budget -= rows * area.cols;
					if (rows < area.rows) {
						pending.push({ ...area, row: area.row + rows, rows: area.rows - rows });
					}
				}
				timer = setTimeout(step);
			};
			let timer = setTimeout(step, DELAY);
			return () => clearTimeout(timer);
		},
	);
	return summary;
}
