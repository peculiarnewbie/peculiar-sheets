import { offsetFormula } from "./refs";

const NUMERIC = /^-?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Continue a line of cells past its end, as dragging the fill handle does.
 * `step` is +1 towards higher rows/columns and -1 towards lower ones.
 */
export function fillLine(
	source: readonly string[],
	count: number,
	step: 1 | -1,
	axis: "row" | "col",
): string[] {
	const length = source.length;
	if (length === 0) return [];
	const numbers = source.map((text) => (NUMERIC.test(text) ? Number(text) : Number.NaN));
	const first = numbers[0] ?? Number.NaN;
	const delta = length > 1 ? (numbers[1] ?? Number.NaN) - first : 0;
	const isSeries =
		length > 1 && numbers.every((value, index) => Math.abs(value - (first + delta * index)) < 1e-9);
	return Array.from({ length: count }, (_, offset) => {
		const position = step === 1 ? length + offset : -1 - offset;
		if (isSeries) return String(Number((first + delta * position).toPrecision(15)));
		const sourceIndex = ((position % length) + length) % length;
		const text = source[sourceIndex] ?? "";
		const moved = position - sourceIndex;
		return axis === "row" ? offsetFormula(text, moved, 0) : offsetFormula(text, 0, moved);
	});
}
