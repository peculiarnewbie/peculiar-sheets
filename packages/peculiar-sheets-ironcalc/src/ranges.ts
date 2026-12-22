import { getTokens } from "@ironcalc/wasm";

export interface RemovedRows {
	/** Name of the sheet that loses rows. */
	sheetName: string;
	/** First removed row, counted from 1. */
	first: number;
	count: number;
}

/**
 * IronCalc writes `#REF!` for each end of a range that is removed. Spreadsheets
 * shrink the range, and write a single `#REF!` only when no row is left. Returns
 * how such a formula should read, or undefined when no range loses an end and
 * the engine's own rewrite is right.
 */
export function repairRanges(
	formula: string,
	formulaSheet: string,
	{ sheetName, first, count }: RemovedRows,
): string | undefined {
	const last = first + count - 1;
	const removed = (row: number) => row >= first && row <= last;
	// Skip the tokenizer for the many formulas that never mention a removed row.
	if (!formula.match(/\d+/g)?.some((digits) => removed(Number(digits)))) return undefined;
	let repaired = false;
	let output = "=";
	let copied = 0;
	// Token offsets count Unicode scalar values, not UTF-16 units.
	const chars = Array.from(formula.slice(1));
	for (const { token, start, end } of getTokens(chars.join(""))) {
		if (typeof token !== "object" || !("Reference" in token || "Range" in token)) continue;
		const named = "Range" in token ? token.Range.sheet : token.Reference.sheet;
		if ((named ?? formulaSheet).toLowerCase() !== sheetName.toLowerCase()) continue;

		const raw = chars.slice(start, end).join("");
		const prefix = raw.slice(0, raw.lastIndexOf("!") + 1);
		// Everything before each corner's row number, then the number itself.
		const corners = raw
			.slice(prefix.length)
			.split(":")
			.map((corner) => /^(.*?)(\d+)\s*$/.exec(corner));
		const rows = corners.map((corner) => Number(corner?.[2] ?? Number.NaN));
		// Whole columns have no rows to move.
		if (rows.some(Number.isNaN)) continue;

		const low = Math.min(...rows);
		const high = Math.max(...rows);
		repaired ||= rows.length > 1 && (removed(low) || removed(high));
		let next = "#REF!";
		if (!removed(low) || !removed(high)) {
			const nextLow = low > last ? low - count : Math.min(low, first);
			const nextHigh = high > last ? high - count : Math.min(high, first - 1);
			next =
				prefix +
				corners
					.map((corner, index) => `${corner?.[1]}${rows[index] === low ? nextLow : nextHigh}`)
					.join(":");
		}
		output += chars.slice(copied, start).join("") + next;
		copied = end;
	}
	return repaired ? output + chars.slice(copied).join("") : undefined;
}
