import { offsetFormula } from "./refs";
import { MONTHS, momentParts, readTyped, serialNumber, shownParts, wouldChange } from "./typed";

// What dragging the fill handle writes: the rest of a series, if the cells look like
// one, and otherwise the same cells again.

/** What to type at a position. The cells filled from start at 0, those before it are below 0. */
type Series = (position: number) => string;
type Axis = "row" | "col";

const NUMERIC = /^-?(?:\d+\.?\d*|\.\d+)$/;
const COUNTED = /^(.*?\D)(\d{1,15})$/s;
const MONTH_OF_YEAR = /^([a-z]+)( |-|, ?)(\d{4})$/i;
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_SECONDS = 86_400;

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

/** Reads every cell the same way, or gives up. */
function readAll<T>(source: readonly string[], read: (text: string) => T | undefined) {
	const found = source.map(read);
	return found.every(isDefined) ? found : undefined;
}

/** The step between numbers if it is always the same one, and `single` if there is only one. */
function stepOf(numbers: readonly number[], single: number): number | undefined {
	const [first = 0, second] = numbers;
	if (second === undefined) return single;
	const step = second - first;
	const isEven = numbers.every((value, index) => Math.abs(value - (first + step * index)) < 1e-9);
	return isEven ? step : undefined;
}

function numberSeries(source: readonly string[]): Series | undefined {
	// A number alone is as likely to be meant for every cell.
	if (source.length < 2) return undefined;
	const numbers = readAll(source, (text) => (NUMERIC.test(text) ? Number(text) : undefined));
	const step = numbers && stepOf(numbers, 0);
	const first = numbers?.[0];
	if (step === undefined || first === undefined) return undefined;
	return (position) => String(Number((first + step * position).toPrecision(15)));
}

/** Dates and times, given as plain numbers: the cells take over the format as well. */
function momentSeries(source: readonly string[]): Series | undefined {
	const moments = readAll(source, (text) => {
		const typed = readTyped(text);
		const { date, time } = shownParts(typed?.format ?? "general");
		return typed && (date || time) ? { number: typed.number, date } : undefined;
	});
	const first = moments?.[0];
	if (!moments || !first || moments.some(({ date }) => date !== first.date)) return undefined;
	const numbers = moments.map(({ number }) => number);
	const byMonth = first.date ? monthSeries(numbers) : undefined;
	// From a date alone, day by day; from a time, hour by hour.
	const step = stepOf(numbers, first.date ? 1 : 1 / 24);
	if (!byMonth && step === undefined) return undefined;
	return (position) => {
		const number = byMonth?.(position) ?? first.number + (step ?? 0) * position;
		// Before midnight is the evening before, not a time below zero.
		const real = first.date || number > -1e-9 ? number : number - Math.floor(number);
		return String(Math.round(real * DAY_SECONDS) / DAY_SECONDS);
	};
}

/** The same day of every month, or its last. */
function monthSeries(numbers: readonly number[]): ((position: number) => number) | undefined {
	const parts = numbers.map(momentParts);
	const [first] = parts;
	const lastDay = (month: number) => new Date(Date.UTC(1900, month + 1, 0)).getUTCDate();
	const step = stepOf(
		parts.map(({ month }) => month),
		0,
	);
	if (!first || !step || parts.some(({ time }) => Math.abs(time - first.time) > 1e-9)) {
		return undefined;
	}
	const day = Math.max(...parts.map((part) => part.day));
	if (parts.some((part) => part.day !== Math.min(day, lastDay(part.month)))) return undefined;
	const isLast = parts.every((part) => part.day === lastDay(part.month));
	const wanted = isLast && parts.some((part) => part.day !== day) ? 31 : day;
	return (position) => {
		const month = first.month + step * position;
		const year = 1900 + Math.floor(month / 12);
		const number = serialNumber(year, wrap(month, 12) + 1, Math.min(wanted, lastDay(month)));
		return (number ?? 0) + first.time;
	};
}

/** Writes a name the way the first cell does: MON, mon or Mon, and in full or not. */
function inStyleOf(source: readonly string[]): (name: string) => string {
	const [first = ""] = source;
	// "May" says nothing about how the others would be written.
	const isShort = source.every((text) => text.length === 3);
	return (name) => {
		const text = isShort ? name.slice(0, 3) : name;
		if (first === first.toUpperCase()) return text.toUpperCase();
		if (first === first.toLowerCase()) return text;
		return text.charAt(0).toUpperCase() + text.slice(1);
	};
}

const placeIn = (names: readonly string[], text: string): number | undefined => {
	const word = text.toLowerCase();
	const index = names.findIndex((name) => name === word || name.slice(0, 3) === word);
	return index < 0 ? undefined : index;
};
const wrap = (value: number, length: number) => ((value % length) + length) % length;

function nameSeries(source: readonly string[]): Series | undefined {
	for (const names of [WEEKDAYS, MONTHS]) {
		const places = readAll(source, (text) => placeIn(names, text));
		const first = places?.[0];
		if (!places || first === undefined) continue;
		const step = places.length > 1 ? (places[1] ?? 0) - first : 1;
		const at = (position: number) => wrap(first + step * position, names.length);
		if (places.some((place, index) => place !== at(index))) return undefined;
		const write = inStyleOf(source);
		return (position) => write(names[at(position)] ?? "");
	}
	return undefined;
}

function monthOfYearSeries(source: readonly string[]): Series | undefined {
	const months = readAll(source, (text) => {
		const [, name = "", mark = "", year] = MONTH_OF_YEAR.exec(text) ?? [];
		const month = placeIn(MONTHS, name);
		return month === undefined ? undefined : { name, mark, count: Number(year) * 12 + month };
	});
	const first = months?.[0];
	const step =
		months &&
		stepOf(
			months.map(({ count }) => count),
			1,
		);
	if (!first || step === undefined) return undefined;
	const write = inStyleOf(months.map(({ name }) => name));
	return (position) => {
		const count = first.count + step * position;
		return `${write(MONTHS[wrap(count, 12)] ?? "")}${first.mark}${Math.floor(count / 12)}`;
	};
}

/** Text that ends in a number: "Item 1", "INV-008". */
function countedSeries(source: readonly string[]): Series | undefined {
	const items = readAll(source, (text) => {
		if (!text.startsWith("'") && wouldChange(text)) return undefined;
		const [, before, digits = ""] = COUNTED.exec(text) ?? [];
		return before === undefined ? undefined : { before, digits, number: Number(digits) };
	});
	const first = items?.[0];
	const step =
		items &&
		stepOf(
			items.map(({ number }) => number),
			1,
		);
	if (!first || step === undefined || items.some(({ before }) => before !== first.before)) {
		return undefined;
	}
	const width = first.digits.startsWith("0") ? first.digits.length : 0;
	return (position) =>
		first.before + String(Math.abs(first.number + step * position)).padStart(width, "0");
}

const KINDS = [numberSeries, momentSeries, nameSeries, monthOfYearSeries, countedSeries];

/**
 * Continue a line of cells past its end, as dragging the fill handle does.
 * `step` is +1 towards higher rows/columns and -1 towards lower ones.
 */
export function fillLine(
	source: readonly string[],
	count: number,
	step: 1 | -1,
	axis: Axis,
): string[] {
	for (const kind of KINDS) {
		const series = kind(source);
		if (!series) continue;
		return Array.from({ length: count }, (_, offset) =>
			series(step === 1 ? source.length + offset : -1 - offset),
		);
	}
	return copyLine(source, count, step, axis);
}

/** Repeat a line of cells past its end. Formulas follow their place. */
export function copyLine(
	source: readonly string[],
	count: number,
	step: 1 | -1,
	axis: Axis,
): string[] {
	const length = source.length;
	if (length === 0) return [];
	return Array.from({ length: count }, (_, offset) => {
		const position = step === 1 ? length + offset : -1 - offset;
		const from = wrap(position, length);
		const moved = position - from;
		const text = source[from] ?? "";
		return axis === "row" ? offsetFormula(text, moved, 0) : offsetFormula(text, 0, moved);
	});
}
