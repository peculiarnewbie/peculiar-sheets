// What the engine makes of typed text, and what it leaves as text although other
// spreadsheets don't: times, dates with a time, months by name, £ and ¥.

export interface TypedNumber {
	/** Dates and times are days since 30 December 1899. */
	number: number;
	/** The number format that shows it as it was typed. */
	format: string;
	/** The engine reads this by itself. */
	known: boolean;
}

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);
export const MONTHS = [
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
];

const TIME = /^(\d{1,4}):([0-5]\d)(?::([0-5]\d))?(?:\s?([ap]m))?$/i;
const HOUR = /^(\d{1,2})\s?([ap]m)$/i;
const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d\d)$/;
const ISO_DATE = /^(\d{4})([/.-])(\d{1,2})\2(\d{1,2})$/;
const MONTH_FIRST = /^([a-z]{3,9}) (\d{1,2}),? (\d{4})$/i;
const DAY_FIRST = /^(\d{1,2})([ -])([a-z]{3,9})\2(\d{4}|\d\d)$/i;
const DATE_AND_TIME = /^(.*\d),? (\d{1,2}(?::[\d:]+)?(?:\s?[ap]m)?)$/i;
const MONEY = /^(-?)([£¥])((?:\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?)$/;

const NUMBER = /^[-+]?[$€]?\s*[-+]?(?:\d[\d,]*\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*[%€$]?$/i;
const ERROR = /^#(?:n\/a|n\/impl!|div\/0!|name\?|(?:ref|value|num|null|spill|calc|circ|error)!)$/i;

interface Part {
	number: number;
	format: string;
}

export function readTime(text: string): Part | undefined {
	const match = TIME.exec(text);
	const short = match ? undefined : HOUR.exec(text);
	const hour = match?.[1] ?? short?.[1];
	if (hour === undefined) return undefined;
	const half = (match?.[4] ?? short?.[2])?.toLowerCase();
	let hours = Number(hour);
	if (half) {
		if (hours < 1 || hours > 12) return undefined;
		hours = (hours % 12) + (half === "pm" ? 12 : 0);
	}
	const seconds = match?.[3];
	const number = (hours * 3600 + Number(match?.[2] ?? 0) * 60 + Number(seconds ?? 0)) / 86_400;
	if (hours >= 24) return { number, format: "[h]:mm:ss" };
	const format = `${/^0\d/.test(hour) ? "hh" : "h"}:mm${seconds ? ":ss" : ""}`;
	return { number, format: half ? `${format} AM/PM` : format };
}

export function serialNumber(year: number, month: number, day: number): number | undefined {
	const at = new Date(Date.UTC(year, month - 1, day));
	const isReal = at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
	return isReal && year >= 1900 ? (at.getTime() - EPOCH) / DAY : undefined;
}

/** `month` counts from January 1900, and `time` is the part of the day that has passed. */
export function momentParts(number: number): { month: number; day: number; time: number } {
	const date = Math.floor(number + 1e-9);
	const at = new Date(EPOCH + date * DAY);
	const month = (at.getUTCFullYear() - 1900) * 12 + at.getUTCMonth();
	return { month, day: at.getUTCDate(), time: number - date };
}

/** As in the engine: 29 is 2029 and 30 is 1930. */
export const fullYear = (text: string) =>
	text.length === 4 ? Number(text) : Number(text) + (Number(text) < 30 ? 2000 : 1900);

function monthByName(name: string): { month: number; format: string } | undefined {
	const word = name.toLowerCase();
	const index = MONTHS.findIndex((month) => month === word || month.slice(0, 3) === word);
	return index < 0 ? undefined : { month: index + 1, format: word.length === 3 ? "mmm" : "mmmm" };
}

function readDate(text: string): TypedNumber | undefined {
	const letters = (letter: string, digits: string) => letter.repeat(digits.length);
	const dated = (number: number | undefined, format: string, known: boolean) =>
		number === undefined ? undefined : { number, format, known };

	const numeric = NUMERIC_DATE.exec(text);
	if (numeric) {
		const [, month = "", mark = "", day = "", year = ""] = numeric;
		const format = [letters("m", month), letters("d", day), letters("y", year)].join(mark);
		return dated(serialNumber(fullYear(year), Number(month), Number(day)), format, true);
	}
	const iso = ISO_DATE.exec(text);
	if (iso) {
		const [, year = "", mark = "", month = "", day = ""] = iso;
		const format = ["yyyy", letters("m", month), letters("d", day)].join(mark);
		return dated(serialNumber(Number(year), Number(month), Number(day)), format, true);
	}
	const monthFirst = MONTH_FIRST.exec(text);
	if (monthFirst) {
		const [, name = "", day = "", year = ""] = monthFirst;
		const named = monthByName(name);
		const number = named && serialNumber(Number(year), named.month, Number(day));
		return dated(number, `${named?.format} d, yyyy`, false);
	}
	const dayFirst = DAY_FIRST.exec(text);
	if (dayFirst) {
		const [, day = "", mark = "", name = "", year = ""] = dayFirst;
		const named = monthByName(name);
		const number = named && serialNumber(fullYear(year), named.month, Number(day));
		return dated(number, ["d", named?.format, letters("y", year)].join(mark), false);
	}
	return undefined;
}

/** The date, time or amount of money that typed text stands for; undefined for anything else. */
export function readTyped(typed: string): TypedNumber | undefined {
	const text = typed.trim();
	// Most cells hold plain numbers or longer text, so get those out of the way.
	if (text.length < 2 || text.length > 40 || /^\d+\.?\d*$/.test(text) || !/\d/.test(text)) {
		return undefined;
	}
	const money = MONEY.exec(text);
	if (money) {
		const [, sign = "", currency = "", digits = "", decimals] = money;
		const number = Number(sign + digits.replaceAll(",", ""));
		return { number, format: `[$${currency}]#,##0${decimals ? ".00" : ""}`, known: false };
	}
	const time = readTime(text);
	if (time) return { ...time, known: false };
	const date = readDate(text);
	if (date) return date;
	const [, first = "", second = ""] = DATE_AND_TIME.exec(text) ?? [];
	const day = readDate(first);
	const clock = readTime(second);
	if (!day || !clock || clock.number >= 1) return undefined;
	return {
		number: day.number + clock.number,
		format: `${day.format} ${clock.format}`,
		known: false,
	};
}

/** How dates are written in a place. */
export interface DateStyle {
	order: "dmy" | "mdy" | "ymd";
	separator: string;
}

/** Text that types in this moment, to the second. A time of day alone has no date. */
export function describeMoment(
	number: number,
	{ order, separator }: DateStyle = { order: "mdy", separator: "/" },
): string {
	const seconds = Math.round(number * 86_400);
	const at = new Date(EPOCH + seconds * 1000);
	const time = at.toISOString().slice(11, 19);
	if (seconds < 86_400) return time;
	const date = Array.from(order, (letter) => {
		if (letter === "d") return at.getUTCDate();
		return letter === "m" ? at.getUTCMonth() + 1 : at.getUTCFullYear();
	}).join(separator);
	return seconds % 86_400 === 0 ? date : `${date} ${time}`;
}

/** Whether typing this text gives a number, a formula or the like, and not the text itself. */
export function wouldChange(text: string): boolean {
	return (
		/^['=]./.test(text) ||
		/^[-+]\s*\S/.test(text) ||
		/^(?:true|false)$/i.test(text) ||
		ERROR.test(text) ||
		NUMBER.test(text.trim()) ||
		readTyped(text) !== undefined
	);
}

/** Which parts of a moment a number format shows. */
export function shownParts(format: string): { date: boolean; time: boolean } {
	const letters = format.replace(/"[^"]*"|\[(?!h+\]|m+\]|s+\])[^\]]*\]|\\.|general|am\/pm/gi, "");
	const time = /[hs]/i.test(letters);
	return { date: /[dy]/i.test(letters) || (!time && /m/i.test(letters)), time };
}
