import {
	canonicalFormula,
	describeMoment,
	type Locale,
	localizeFormula,
	momentParts,
	type RuleInput,
	readLocal,
	readTyped,
	serialNumber,
	shownParts,
} from "@peculiarnewbie/sheet-core";

// Conditional formatting as a form: what people choose and type, and the rules it makes.

type Of<T extends RuleInput["type"]> = Extract<RuleInput, { type: T }>;
export type Look = Of<"Formula">["format"];
export type Period = Of<"TimePeriod">["time_period"];
export type Threshold = Of<"ColorScale">["thresholds"][number];
type Point = Threshold["cfvo"];
type ValueOperator = Of<"CellIs">["operator"];
type TextOperator = Of<"Text">["operator"];
type Color = Threshold["color"];

/** How many values each condition compares the cells with, and what to call it. */
export const CONDITIONS = {
	notBlank: { label: "Is not empty", values: 0 },
	blank: { label: "Is empty", values: 0 },
	contains: { label: "Text contains", values: 1 },
	notContains: { label: "Text does not contain", values: 1 },
	begins: { label: "Text starts with", values: 1 },
	ends: { label: "Text ends with", values: 1 },
	exactly: { label: "Text is exactly", values: 1 },
	period: { label: "Date is", values: 0 },
	before: { label: "Date is before", values: 1 },
	after: { label: "Date is after", values: 1 },
	greater: { label: "Is greater than", values: 1 },
	atLeast: { label: "Is greater than or equal to", values: 1 },
	less: { label: "Is less than", values: 1 },
	atMost: { label: "Is less than or equal to", values: 1 },
	equal: { label: "Is equal to", values: 1 },
	notEqual: { label: "Is not equal to", values: 1 },
	between: { label: "Is between", values: 2 },
	notBetween: { label: "Is not between", values: 2 },
	duplicate: { label: "Occurs more than once", values: 0 },
	unique: { label: "Occurs only once", values: 0 },
	top: { label: "Is among the highest", values: 1 },
	bottom: { label: "Is among the lowest", values: 1 },
	aboveAverage: { label: "Is above average", values: 0 },
	belowAverage: { label: "Is below average", values: 0 },
	error: { label: "Is an error", values: 0 },
	formula: { label: "Custom formula is", values: 1 },
} as const satisfies Record<string, { label: string; values: 0 | 1 | 2 }>;
export type ConditionId = keyof typeof CONDITIONS;
export const CONDITION_IDS = Object.keys(CONDITIONS) as ConditionId[];

export const PERIODS: readonly { period: Period; label: string }[] = [
	{ period: "Today", label: "today" },
	{ period: "Tomorrow", label: "tomorrow" },
	{ period: "Yesterday", label: "yesterday" },
	{ period: "Last7Days", label: "in the last 7 days" },
	{ period: "Next7Days", label: "in the next 7 days" },
	{ period: "LastWeek", label: "last week" },
	{ period: "ThisWeek", label: "this week" },
	{ period: "NextWeek", label: "next week" },
	{ period: "LastMonth", label: "last month" },
	{ period: "ThisMonth", label: "this month" },
	{ period: "NextMonth", label: "next month" },
	{ period: "LastYear", label: "last year" },
	{ period: "ThisYear", label: "this year" },
	{ period: "NextYear", label: "next year" },
];

const VALUES: Partial<Record<ConditionId, ValueOperator>> = {
	greater: "GreaterThan",
	atLeast: "GreaterThanOrEqual",
	less: "LessThan",
	atMost: "LessThanOrEqual",
	equal: "Equal",
	notEqual: "NotEqual",
	between: "Between",
	notBetween: "NotBetween",
};
/** The same comparisons, by the names that people expect for dates. */
const DATES: Partial<Record<ConditionId, ValueOperator>> = {
	before: "LessThan",
	after: "GreaterThan",
};
const TEXTS: Partial<Record<ConditionId, TextOperator>> = {
	contains: "Contains",
	notContains: "DoesNotContain",
	begins: "BeginsWith",
	ends: "EndsWith",
	exactly: "Equals",
};
const PLAIN = {
	notBlank: "NotBlanks",
	blank: "Blanks",
	duplicate: "DuplicateValues",
	unique: "UniqueValues",
	aboveAverage: "AboveAverage",
	belowAverage: "BelowAverage",
	error: "Errors",
} as const;
const idOf = (names: Partial<Record<ConditionId, string>>, wanted: string) =>
	CONDITION_IDS.find((id) => names[id] === wanted);

// ── Values ─────────────────────────────────────────────────────────────────

const quoted = (text: string) => `="${text.replaceAll('"', '""')}"`;

/** The formula for a value that somebody typed: a number, a date, a text or a formula. */
export function readValue(typed: string, locale: Locale): string {
	const { text } = readLocal(typed.trim(), locale);
	if (/^=./.test(text)) return canonicalFormula(typed.trim(), locale);
	if (text.startsWith("'")) return quoted(text.slice(1));
	const format = readLocal(typed.trim(), locale).format ?? readTyped(text)?.format;
	const number = readTyped(text)?.number ?? Number(text);
	if (format && Number.isFinite(number)) {
		// A number alone would not say that it was a date.
		const { date, time } = shownParts(format);
		if (!date || time) return `=${number}`;
		const { month, day } = momentParts(number);
		return `=DATE(${1900 + Math.floor(month / 12)},${(month % 12) + 1},${day})`;
	}
	if (/^(?:true|false)$/i.test(text)) return `=${text.toUpperCase()}`;
	const plain = text.replace(/[$€,\s]/g, "");
	return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?%?$/i.test(plain) ? `=${plain}` : quoted(text);
}

/** What to type to get this formula again. */
export function showValue(formula: string, locale: Locale): string {
	const text = /^="((?:[^"]|"")*)"$/.exec(formula)?.[1]?.replaceAll('""', '"');
	if (text !== undefined) return readValue(text, locale) === formula ? text : `'${text}`;
	const [, year, month, day] = /^=DATE\((\d+),(\d+),(\d+)\)$/i.exec(formula) ?? [];
	const date = serialNumber(Number(year), Number(month), Number(day));
	if (year && date !== undefined) return describeMoment(date, locale);
	const local = localizeFormula(formula, locale);
	return /^=(?:[-+]?[\d.]+(?:e[-+]?\d+)?%?|TRUE|FALSE)$/i.test(formula) ? local.slice(1) : local;
}

// ── Conditions ─────────────────────────────────────────────────────────────

export interface Condition {
	id: ConditionId;
	first: string;
	second: string;
	period: Period;
}
export const EMPTY: Condition = { id: "notBlank", first: "", second: "", period: "Today" };

/** The rule as a condition to fill in. Undefined if the form has none like it. */
export function conditionOf(rule: RuleInput, locale: Locale): Condition | undefined {
	switch (rule.type) {
		case "Formula":
			return { ...EMPTY, id: "formula", first: localizeFormula(rule.formula, locale) };
		case "CellIs": {
			const isDate = /^=DATE\(\d+,\d+,\d+\)$/i.test(rule.formula);
			const dated = isDate ? idOf(DATES, rule.operator) : undefined;
			return {
				...EMPTY,
				id: dated ?? idOf(VALUES, rule.operator) ?? "equal",
				first: showValue(rule.formula, locale),
				second: rule.formula2 ? showValue(rule.formula2, locale) : "",
			};
		}
		case "Text":
			return { ...EMPTY, id: idOf(TEXTS, rule.operator) ?? "contains", first: rule.value };
		case "TimePeriod": {
			const isKnown = PERIODS.some(({ period }) => period === rule.time_period);
			return isKnown ? { ...EMPTY, id: "period", period: rule.time_period } : undefined;
		}
		case "Top10":
		case "Bottom10": {
			const first = `${rule.rank}${rule.percent ? "%" : ""}`;
			return { ...EMPTY, id: rule.type === "Top10" ? "top" : "bottom", first };
		}
		default: {
			const id = idOf(PLAIN, rule.type);
			return id && { ...EMPTY, id };
		}
	}
}

/** The rule that a filled in condition makes, or what is wrong with it. */
export function ruleOf(
	{ id, first, second, period }: Condition,
	look: Look,
	locale: Locale,
	stop_if_true = false,
): RuleInput | string {
	const rest = { format: look, stop_if_true };
	const { values } = CONDITIONS[id];
	if (values > 0 && first.trim() === "") return "Write what to compare the cells with.";
	if (values > 1 && second.trim() === "") return "Write both values.";
	if (id === "period") {
		return { type: "TimePeriod", time_period: period, date1: null, date2: null, ...rest };
	}
	if (id === "formula") {
		const typed = first.trim();
		const formula = canonicalFormula(typed.startsWith("=") ? typed : `=${typed}`, locale);
		return { type: "Formula", formula, ...rest };
	}
	if (id === "top" || id === "bottom") {
		const [, digits, percent] = /^(\d{1,6})\s*(%?)$/.exec(first.trim()) ?? [];
		const rank = Number(digits);
		if (!rank || (percent && rank > 100)) return "Write how many, such as 10 or 10%.";
		return { type: id === "top" ? "Top10" : "Bottom10", rank, percent: percent === "%", ...rest };
	}
	const text = TEXTS[id];
	if (text) return { type: "Text", operator: text, value: first, ...rest };
	const operator = VALUES[id] ?? DATES[id];
	if (operator) {
		const formula = readValue(first, locale);
		const isDated = formula.startsWith("=DATE(") || !/^=["\d]/.test(formula);
		if (DATES[id] && !isDated) {
			return `Write a date, such as ${describeMoment(46_053, locale)}.`;
		}
		const formula2 = values > 1 ? readValue(second, locale) : null;
		return { type: "CellIs", operator, formula, formula2, ...rest };
	}
	return { type: PLAIN[id as keyof typeof PLAIN], ...rest };
}

// ── Colour scales ──────────────────────────────────────────────────────────

export type PointKind = "Min" | "Max" | "Number" | "Percent" | "Percentile" | "Formula";
export interface ScalePoint {
	kind: PointKind;
	value: string;
	color: string;
}

export function pointOf({ cfvo, color }: Threshold, locale: Locale, hex: ColorReader): ScalePoint {
	const shown = hex(color) ?? "#ffffff";
	if (typeof cfvo === "string") return { kind: cfvo, value: "", color: shown };
	const [entry] = Object.entries(cfvo) as [PointKind, string | number][];
	const [kind, value] = entry ?? (["Number", 0] as const);
	const formula = typeof value === "number" ? `=${value}` : value;
	return { kind, value: showValue(formula, locale), color: shown };
}

/** Resolves colours of the document's theme. */
type ColorReader = (color: Color) => string | undefined;

/** The colour scale through these points, or what is wrong with them. */
export function scaleOf(points: readonly ScalePoint[], locale: Locale): Of<"ColorScale"> | string {
	const thresholds: Threshold[] = [];
	for (const { kind, value, color } of points) {
		let cfvo: Point;
		if (kind === "Min" || kind === "Max") cfvo = kind;
		else {
			const formula = readValue(value, locale);
			if (kind === "Formula") cfvo = { Formula: formula };
			else {
				const number = Number(/^=([-+]?[\d.e+-]+)%?$/i.exec(formula)?.[1]);
				if (value.trim() === "" || !Number.isFinite(number))
					return "Write a number for each point.";
				if (kind === "Number") cfvo = { Number: formula.endsWith("%") ? number / 100 : number };
				else if (number < 0 || number > 100) return "Percentages go from 0 to 100.";
				else cfvo = kind === "Percent" ? { Percent: number } : { Percentile: number };
			}
		}
		thresholds.push({ cfvo, color });
	}
	return { type: "ColorScale", thresholds };
}

/** The colours of ready-made scales, from the lowest value to the highest. */
export const SCALES: readonly (readonly string[])[] = [
	["#e67c73", "#ffd666", "#57bb8a"],
	["#57bb8a", "#ffd666", "#e67c73"],
	["#e67c73", "#ffffff", "#57bb8a"],
	["#ffffff", "#57bb8a"],
	["#ffffff", "#e67c73"],
	["#ffffff", "#6d9eeb"],
	["#ffffff", "#ffd666"],
];

export const scalePoints = (colors: readonly string[]): ScalePoint[] =>
	colors.map((color, index) =>
		index === 0
			? { kind: "Min", value: "", color }
			: index === colors.length - 1
				? { kind: "Max", value: "", color }
				: { kind: "Percentile", value: "50", color },
	);

// ── In words ───────────────────────────────────────────────────────────────

/** What a rule does, for the list of them. */
export function describeRule(rule: RuleInput, locale: Locale): string {
	if (rule.type === "ColorScale") return "Colour scale";
	if (rule.type === "DataBar") return "Data bars";
	if (rule.type === "IconSet" || rule.type === "IconRating") return "Icons";
	if (rule.type === "NoErrors") return "Is not an error";
	const condition = conditionOf(rule, locale);
	if (!condition) return "Date is in a certain period";
	const { id, first, second, period } = condition;
	const { label, values } = CONDITIONS[id];
	if (id === "period") {
		return `${label} ${PERIODS.find((entry) => entry.period === period)?.label ?? ""}`;
	}
	if (id === "top" || id === "bottom") return `${label} ${first}`;
	if (TEXTS[id]) return `${label} “${first}”`;
	return [label, values > 0 && first, values > 1 && `and ${second}`].filter(Boolean).join(" ");
}
