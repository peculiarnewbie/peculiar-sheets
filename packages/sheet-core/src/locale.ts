import {
	getAllTimezones,
	getLocaleInfo,
	getSupportedLocales,
	type LocaleInfo,
} from "@peculiarnewbie/ironcalc-wasm";
import type { CellInput } from "./ops";
import {
	type DateStyle,
	fullYear,
	readTime,
	readTyped,
	serialNumber,
	type TypedNumber,
	wouldChange,
} from "./typed";

// Documents hold everything the way people in the United States type it, whatever the
// locale: "1.5", "1/31/2026" and "=SUM(A1,1.5)". So formulas are the same in every copy,
// and another locale changes no cell. What people type is translated on its way in, and
// what they are about to edit on its way out.

export const DEFAULT_LOCALE = "en";
export { getAllTimezones, getSupportedLocales };

export interface Locale extends LocaleInfo, DateStyle {
	id: string;
}

const known = new Map<string, Locale>();

/** Throws for a locale the engine does not know. */
export function localeOf(id: string): Locale {
	const found = known.get(id);
	if (found) return found;
	const info = getLocaleInfo(id);
	const pattern = info.short_date.replace(/"[^"]*"/g, "");
	const order = Array.from(new Set(pattern.replace(/[^dmy]/g, ""))).join("");
	const locale: Locale = {
		...info,
		id,
		order: order === "dmy" || order === "ymd" ? order : "mdy",
		separator: /[/.-]/.exec(pattern)?.[0] ?? "/",
	};
	known.set(id, locale);
	return locale;
}

// ── Formulas ───────────────────────────────────────────────────────────────

/** What a formula holds between the parts that differ: text, sheets, names, references. */
const SAME = String.raw`"(?:[^"]|"")*"?|'(?:[^']|'')*'?|\[[^\]]*\]?|[\p{L}_$][\p{L}\p{N}_.$]*`;
const CANONICAL_PART = new RegExp(
	String.raw`${SAME}|\d+(?:\.\d*)?(?:e[-+]?\d+)?|\.\d+|[,;\\{}()&=<>*/^+-]`,
	"giu",
);
const LOCAL_PART = new RegExp(
	String.raw`${SAME}|\d+(?:,\d+)?(?:e[-+]?\d+)?|,\d+|[,;\\{}()&=<>*/^+-]`,
	"giu",
);

/** Goes through the numbers and separators of a formula, and leaves the rest alone. */
function rewriteFormula(
	formula: string,
	parts: RegExp,
	rewrite: (part: string, inBraces: boolean, afterValue: boolean) => string,
): string {
	let depth = 0;
	let afterValue = false;
	return formula.replace(parts, (part: string) => {
		const follows = afterValue;
		afterValue = !/^[,;\\{(&=<>*/^+-]/.test(part);
		if (part === "{") depth += 1;
		if (part === "}") depth -= 1;
		return /^[\d.,;\\]/.test(part) ? rewrite(part, depth > 0, follows) : part;
	});
}

/** A formula the way people with this locale write it, such as `=SUM(A1;1,5)`. */
export function localizeFormula(formula: string, { decimal }: Locale): string {
	if (decimal !== "," || !formula.startsWith("=")) return formula;
	return rewriteFormula(formula, CANONICAL_PART, (part, inBraces) => {
		if (part === ",") return inBraces ? "\\" : ";";
		return part.replace(".", ",");
	});
}

/** The reverse of `localizeFormula`. Commas between arguments are fine as well. */
export function canonicalFormula(formula: string, { decimal }: Locale): string {
	if (decimal !== "," || !/^[=+-]/.test(formula)) return formula;
	return rewriteFormula(formula, LOCAL_PART, (part, inBraces, afterValue) => {
		if (part === ";") return inBraces ? ";" : ",";
		if (part === "\\" || part === ",") return ",";
		// "A1,5" lists two things. A number that starts with its comma has nothing before it.
		return part.startsWith(",") && afterValue ? part : part.replace(",", ".");
	});
}

// ── Typed text ─────────────────────────────────────────────────────────────

/** What to type into the document. */
export interface Canonical {
	text: string;
	/** The number format that shows it as it was typed, unless its text says so itself. */
	format?: string;
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

const numbers = new WeakMap<Locale, RegExp>();
function numberPattern(locale: Locale): RegExp {
	let found = numbers.get(locale);
	if (!found) {
		const { group, decimal } = locale;
		// People type the usual space and apostrophe, not the ones from the books.
		const between = /\s/.test(group) ? "\\s" : group === "'" ? "['’]" : escaped(group);
		const point = escaped(decimal);
		// 12,34,567 in India
		const middle = locale.currency_format.includes("#,##,##0") ? `(?:${between}\\d{2})*` : "";
		found = new RegExp(
			`^(\\d{1,3}${middle}(?:${between}\\d{3})+|\\d+)(?:${point}(\\d*))?([eE][-+]?\\d+)?$|^${point}(\\d+)$`,
		);
		numbers.set(locale, found);
	}
	return found;
}

/** The same digits as in "1,234.5", or undefined if this is no number. */
function readNumber(text: string, locale: Locale): string | undefined {
	const match = numberPattern(locale).exec(text);
	if (!match) return undefined;
	const [, whole, decimals, exponent = "", bare] = match;
	if (whole === undefined) return `0.${bare}`;
	const digits = whole.replace(/\D+/g, "");
	const grouped = digits === whole ? whole : digits.replace(/\B(?=(?:\d{3})+$)/g, ",");
	return grouped + (decimals ? `.${decimals}` : "") + exponent;
}

function readMoney(sign: string, text: string, locale: Locale): Canonical | undefined {
	for (const symbol of new Set([locale.currency_symbol, "$", "€", "£", "¥"])) {
		const isFirst = text.startsWith(symbol);
		if (!isFirst && !text.endsWith(symbol)) continue;
		const rest = isFirst ? text.slice(symbol.length) : text.slice(0, -symbol.length);
		const digits = readNumber(rest.trim(), locale);
		if (digits === undefined) continue;
		const space = rest.trim() === rest ? "" : " ";
		const currency = symbol === "$" || symbol === "€" ? symbol : `[$${symbol}]`;
		const amount = `#,##0${digits.includes(".") ? ".00" : ""}`;
		return {
			text: sign + digits.replaceAll(",", ""),
			format: isFirst ? currency + space + amount : amount + space + currency,
		};
	}
	return undefined;
}

const NUMERIC_DATE = /^(\d{1,4})([/.-])( ?)(\d{1,2})\2 ?(\d{1,4})\.?$/;
const NAMED_DATE = /^(\d{1,2})(\.? |-| de )(\p{L}[\p{L}\p{M}]*\.?)( |-| de )(\d{4}|\d\d)$/iu;
const EAST_ASIAN_DATE = /^(\d{4})([年년]) ?(\d{1,2})([月월]) ?(\d{1,2})([日일])$/;

const letters = (letter: string, digits: string) => letter.repeat(digits.length);

/** A date in the locale's order, or with a month by its name there. */
function readDate(text: string, locale: Locale): TypedNumber | undefined {
	const dated = (year: string, month: number, day: string, format: string) => {
		const number = serialNumber(fullYear(year), month, Number(day));
		return number === undefined ? undefined : { number, format, known: false };
	};
	const numeric = NUMERIC_DATE.exec(text);
	if (numeric) {
		const [, first = "", mark = "", space = "", second = "", third = ""] = numeric;
		// Where the year comes first, the month comes before the day even without it.
		const isYearFirst = first.length > 2 || (locale.order === "ymd" && third.length < 3);
		const order = isYearFirst ? "ymd" : locale.order === "ymd" ? "mdy" : locale.order;
		const part = (letter: string) => [first, second, third][order.indexOf(letter)] ?? "";
		const [day, month, year] = [part("d"), part("m"), part("y")];
		if (day.length > 2 || (year.length !== 2 && year.length !== 4)) return undefined;
		const format = Array.from(order, (letter) => letters(letter, part(letter)));
		return dated(year, Number(month), day, format.join(mark + space));
	}
	const eastAsian = EAST_ASIAN_DATE.exec(text);
	if (eastAsian) {
		const [, year = "", y, month = "", m, day = "", d] = eastAsian;
		return dated(year, Number(month), day, `yyyy"${y}"m"${m}"d"${d}"`);
	}
	const named = NAMED_DATE.exec(text);
	if (!named) return undefined;
	const [, day = "", before = "", name = "", after = "", year = ""] = named;
	const plain = (month: string) => month.toLowerCase().replace(/\.$/, "");
	const place = (names: readonly string[]) => names.map(plain).indexOf(plain(name));
	const long = place(locale.months);
	const month = long < 0 ? place(locale.months_short) : long;
	if (month < 0) return undefined;
	const between = (part: string) => (part === " de " ? '" de "' : part);
	const shown = long < 0 ? "mmm" : "mmmm";
	const format = `d${between(before)}${shown}${between(after)}${letters("y", year)}`;
	return dated(year, month + 1, day, format);
}

function readMoment(text: string, locale: Locale): TypedNumber | undefined {
	const date = readDate(text, locale);
	if (date) return date;
	const [, first = "", second = ""] =
		/^(.*[^\s,]),? (\d{1,2}(?::[\d:]+)?(?:\s?[ap]m)?)$/i.exec(text) ?? [];
	const day = first === "" ? undefined : readDate(first, locale);
	const time = day && readTime(second);
	if (!day || !time || time.number >= 1) return undefined;
	const format = `${day.format} ${time.format}`;
	return { number: day.number + time.number, format, known: false };
}

/** What somebody meant with this text, typed in this locale. */
export function readLocal(typed: string, locale: Locale): Canonical {
	if (locale.id === DEFAULT_LOCALE || typed === "" || typed.startsWith("'")) {
		return { text: typed };
	}
	const text = typed.trim();
	if (typed.startsWith("=")) return { text: canonicalFormula(typed, locale) };
	if (/\d/.test(text) && text.length <= 40) {
		const [, sign = "", rest = ""] = /^([-+]?)\s*(.*)$/s.exec(text) ?? [];
		const isShare = rest.endsWith("%");
		const number = readNumber(isShare ? rest.slice(0, -1).trim() : rest, locale);
		if (number !== undefined) {
			return { text: `${sign === "-" ? "-" : ""}${number}${isShare ? "%" : ""}` };
		}
		const amount = readMoney(sign === "-" ? "-" : "", rest, locale);
		if (amount) return amount;
		const moment = readMoment(text, locale);
		if (moment) return { text: String(moment.number), format: moment.format };
		// Times and English months read the same everywhere, but not "1/31/2026".
		if (!/^\d+[/.-]\d+[/.-]/.test(text) && readTyped(text)) return { text: typed };
	}
	if (/^[-+]\s*[^\s\d.,]/.test(text)) return { text: canonicalFormula(text, locale) };
	const isTheSame = /^(?:true|false|#.*)$/i.test(text);
	return { text: wouldChange(typed) && !isTheSame ? `'${typed}` : typed };
}

/** The same as an entry of an input operation. */
export function localInput(row: number, col: number, typed: string, locale: Locale): CellInput {
	const { text, format } = readLocal(typed, locale);
	return format === undefined ? [row, col, text] : [row, col, text, format];
}

/**
 * What to show somebody who is about to edit this. A cell that holds text gets an
 * apostrophe if it would be something else when typed again.
 */
export function showLocal(text: string, isText: boolean, locale: Locale): string {
	if (locale.id === DEFAULT_LOCALE || text === "" || text.startsWith("'")) return text;
	if (text.startsWith("=")) return localizeFormula(text, locale);
	if (isText) {
		const read = readLocal(text, locale);
		const isTheSame = read.format === undefined && read.text.replace(/^'/, "") === text;
		return isTheSame ? text : `'${text}`;
	}
	return /^-?\d*\.\d+/.test(text) ? text.replace(".", locale.decimal) : text;
}
