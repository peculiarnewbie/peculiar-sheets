import type { CfRuleInput, Cfvo } from "@peculiarnewbie/ironcalc-wasm";
import type { Area, Axis, SheetId, StructuralOp } from "./ops";
import { type CellRef, offsetFormula, shiftFormula } from "./refs";
import { overlaps, type Span, shiftArea } from "./shift";

// Conditional formatting. The engine works out what the rules make of the cells. Which
// rules there are is kept here, because its own way of moving them loses formulas whose
// first cell is removed, and gives them no lasting id to change them by.

export type RuleInput = CfRuleInput;
export const RULE_TYPES = [
	"ColorScale",
	"CellIs",
	"Formula",
	"Text",
	"TimePeriod",
	"DuplicateValues",
	"UniqueValues",
	"Blanks",
	"NotBlanks",
	"Errors",
	"NoErrors",
	"AboveAverage",
	"BelowAverage",
	"Top10",
	"Bottom10",
	"DataBar",
	"IconSet",
	"IconRating",
] as const satisfies readonly RuleInput["type"][];

/** Formulas in it are written for the top left cell of the block around its areas. */
export interface Rule {
	id: string;
	areas: Area[];
	rule: RuleInput;
}
/** A sheet's rules are in order: where two set the same thing, the first one wins. */
export type RuleOp =
	/** Adds a rule or changes it. `at` is its place among them: the last one if absent. */
	| { t: "rule"; sheet: SheetId; rule: Rule; at?: number }
	| { t: "removeRule"; sheet: SheetId; id: string };

/** Rewrites every formula in a rule. */
export function mapRule(rule: RuleInput, change: (formula: string) => string): RuleInput {
	const value = (held: Cfvo): Cfvo =>
		typeof held === "object" && "Formula" in held ? { Formula: change(held.Formula) } : held;
	switch (rule.type) {
		case "Formula":
			return { ...rule, formula: change(rule.formula) };
		case "CellIs": {
			// The engine leaves it out, whatever its types say.
			const formula2 = rule.formula2 ? change(rule.formula2) : null;
			return { ...rule, formula: change(rule.formula), formula2 };
		}
		case "ColorScale":
			return {
				...rule,
				thresholds: rule.thresholds.map((entry) => ({ ...entry, cfvo: value(entry.cfvo) })),
			};
		case "IconSet":
			return {
				...rule,
				thresholds: rule.thresholds.map((entry) => ({ ...entry, cfvo: value(entry.cfvo) })),
			};
		case "IconRating":
			return {
				...rule,
				thresholds: rule.thresholds.map(([held, strict]): [Cfvo, boolean] => [value(held), strict]),
			};
		case "DataBar":
			return { ...rule, min: rule.min && value(rule.min), max: rule.max && value(rule.max) };
		default:
			return rule;
	}
}

/** Applies a change of formulas to all of a sheet's rules. The same list if nothing changes. */
export function mapRules(
	rules: readonly Rule[],
	change: (formula: string) => string,
): readonly Rule[] {
	let isChanged = false;
	const note = (formula: string) => {
		const next = change(formula);
		isChanged ||= next !== formula;
		return next;
	};
	const next = rules.map((entry) => ({ ...entry, rule: mapRule(entry.rule, note) }));
	return isChanged ? next : rules;
}

const firstOf = (areas: readonly Area[], axis: Axis) =>
	Math.min(...areas.map((area) => area[axis]));

/** The rule after rows or columns of its own sheet changed; undefined if nothing is left. */
export function shiftRule(entry: Rule, change: StructuralOp, sheetName: string): Rule | undefined {
	const areas = entry.areas.flatMap((area) => shiftArea(area, change) ?? []);
	if (areas.length === 0) return undefined;
	const { axis, at, count } = change;
	let steps = 0;
	if (change.t === "remove") {
		// Its formulas are written for the first cell. If that one goes, write them for the
		// first one that stays, before the references to it turn into errors.
		const end = at + count;
		const staying = entry.areas.flatMap((area) => {
			const isGone = area[axis] >= at && area[axis] < end;
			if (!isGone) return [area];
			const last = area[axis] + (axis === "row" ? area.rows : area.cols);
			return last > end ? [{ ...area, [axis]: end }] : [];
		});
		steps = firstOf(staying, axis) - firstOf(entry.areas, axis);
	}
	const shift = { kind: change.t, axis, at, count, sheetName };
	const rule = mapRule(entry.rule, (formula) => {
		const moved = offsetFormula(formula, axis === "row" ? steps : 0, axis === "col" ? steps : 0);
		return shiftFormula(moved, sheetName, shift).text;
	});
	return { ...entry, areas, rule };
}

export function shiftRules(
	rules: readonly Rule[],
	change: StructuralOp,
	sheetName: string,
): readonly Rule[] {
	if (rules.length === 0) return rules;
	return rules.flatMap((entry) => shiftRule(entry, change, sheetName) ?? []);
}

// ── Copied cells ───────────────────────────────────────────────────────────

/** What is left of an area without the part under another one, in up to four pieces. */
export function without(area: Area, hole: Area): Area[] {
	if (!overlaps(area, hole)) return [area];
	const top = Math.max(area.row, hole.row);
	const bottom = Math.min(area.row + area.rows, hole.row + hole.rows);
	const left = Math.max(area.col, hole.col);
	const right = Math.min(area.col + area.cols, hole.col + hole.cols);
	const beside = { row: top, rows: bottom - top };
	return [
		{ ...area, rows: top - area.row },
		{ ...beside, col: area.col, cols: left - area.col },
		{ ...beside, col: right, cols: area.col + area.cols - right },
		{ ...area, row: bottom, rows: area.row + area.rows - bottom },
	].filter(({ rows, cols }) => rows > 0 && cols > 0);
}

/** Joins areas that together are one again, such as a column and the cell below it. */
export function joinAreas(areas: readonly Area[]): Area[] {
	const result = [...areas];
	for (let i = 0; i < result.length; i++) {
		for (let j = 0; j < result.length; j++) {
			const a = result[i];
			const b = result[j];
			if (!a || !b || i === j) continue;
			const below = a.col === b.col && a.cols === b.cols && a.row + a.rows === b.row;
			const beside = a.row === b.row && a.rows === b.rows && a.col + a.cols === b.col;
			if (!below && !beside) continue;
			result[i] = below ? { ...a, rows: a.rows + b.rows } : { ...a, cols: a.cols + b.cols };
			result.splice(j, 1);
			// The larger area may fit to others that did not fit before.
			i = -1;
			break;
		}
	}
	return result;
}

/** Puts a rule on other areas, with its formulas meaning the same. Undefined if they can't. */
function withAreas(entry: Rule, areas: Area[]): Rule | undefined {
	const rows = firstOf(areas, "row") - firstOf(entry.areas, "row");
	const cols = firstOf(areas, "col") - firstOf(entry.areas, "col");
	let isLost = false;
	const rule = mapRule(entry.rule, (formula) => {
		const moved = offsetFormula(formula, rows, cols);
		isLost ||= moved.includes("#REF!") && !formula.includes("#REF!");
		return moved;
	});
	return isLost ? undefined : { ...entry, areas, rule };
}

export interface CopiedBlock {
	/** Where the cells come from. */
	from: Area;
	/** The cells they are copied to, once or repeated. */
	to: Area;
	/** Where one of the repeats begins. The first one begins where `to` does if absent. */
	start?: CellRef;
	/** The cells were moved, so the rules leave where they come from. */
	cut?: boolean;
}

/** More repeats of a rule's areas than this would only slow the document down. */
const MAX_REPEATS = 500;

interface SheetRules {
	sheet: SheetId;
	rules: readonly Rule[];
}

/** Takes an area out of the rules of a sheet. */
function clearRules({ sheet, rules }: SheetRules, holes: readonly Area[]): RuleOp[] {
	return rules.flatMap((entry): RuleOp[] => {
		const isTouched = entry.areas.some((area) => holes.some((hole) => overlaps(area, hole)));
		if (!isTouched) return [];
		const rest = joinAreas(
			holes.reduce<Area[]>(
				(areas, hole) => areas.flatMap((area) => without(area, hole)),
				entry.areas,
			),
		);
		const rule = rest.length > 0 ? withAreas(entry, rest) : undefined;
		return [rule ? { t: "rule", sheet, rule } : { t: "removeRule", sheet, id: entry.id }];
	});
}

/**
 * Where a part of the copied cells ends up along one axis. A part that is as long as all
 * of them leaves no gaps, however often they are repeated.
 */
function repeats(part: Span, size: number, to: Span, start: number): Span[] {
	if (part.from === 0 && part.to === size - 1) return [to];
	const found: Span[] = [];
	for (let at = start - Math.ceil((start - to.from) / size) * size; at <= to.to; at += size) {
		const from = Math.max(to.from, at + part.from);
		const end = Math.min(to.to, at + part.to);
		if (from <= end) found.push({ from, to: end });
		if (found.length > MAX_REPEATS) return [];
	}
	return found;
}

/** Where a rule's part of the copied cells ends up. */
function copiedAreas(entry: Rule, { from, to, start = to }: CopiedBlock): Area[] {
	const areas = entry.areas.flatMap((area): Area[] => {
		const rows = {
			from: Math.max(0, area.row - from.row),
			to: Math.min(area.row + area.rows, from.row + from.rows) - from.row - 1,
		};
		const cols = {
			from: Math.max(0, area.col - from.col),
			to: Math.min(area.col + area.cols, from.col + from.cols) - from.col - 1,
		};
		if (rows.from > rows.to || cols.from > cols.to) return [];
		const down = repeats(rows, from.rows, { from: to.row, to: to.row + to.rows - 1 }, start.row);
		const across = repeats(cols, from.cols, { from: to.col, to: to.col + to.cols - 1 }, start.col);
		return down.flatMap((row) =>
			across.map((col) => ({
				row: row.from,
				col: col.from,
				rows: row.to - row.from + 1,
				cols: col.to - col.from + 1,
			})),
		);
	});
	return areas.length > MAX_REPEATS ? [] : areas;
}

/**
 * The operations that let rules follow copied cells, as other formatting does. `newId`
 * names a copy of a rule, for another sheet or when its formulas do not let it grow.
 */
export function copyRules(
	source: SheetRules,
	target: SheetRules,
	block: CopiedBlock,
	newId: () => string,
): RuleOp[] {
	const { sheet } = target;
	const { from, to, cut = false } = block;
	const copyOf = (entry: Rule, areas: readonly Area[], at?: number): RuleOp[] => {
		const copy = areas.length > 0 ? withAreas(entry, joinAreas(areas)) : undefined;
		const place = at === undefined ? {} : { at };
		return copy ? [{ t: "rule", sheet, rule: { ...copy, id: newId() }, ...place }] : [];
	};
	if (source.sheet !== sheet) {
		return [
			...(cut ? clearRules(source, [from]) : []),
			...clearRules(target, [to]),
			...source.rules.flatMap((entry) => copyOf(entry, copiedAreas(entry, block))),
		];
	}
	const holes = cut ? [from, to] : [to];
	let added = 0;
	return target.rules.flatMap((entry, index): RuleOp[] => {
		const copied = copiedAreas(entry, block);
		const cleared = clearRules({ sheet, rules: [entry] }, holes);
		if (copied.length === 0) {
			if (cleared[0]?.t === "removeRule") added -= 1;
			return cleared;
		}
		const kept = holes.reduce<Area[]>(
			(areas, hole) => areas.flatMap((area) => without(area, hole)),
			entry.areas,
		);
		const areas = joinAreas([...kept, ...copied]);
		if (JSON.stringify(areas) === JSON.stringify(joinAreas(entry.areas))) return [];
		const grown = withAreas(entry, areas);
		if (grown) return [{ t: "rule", sheet, rule: grown }];
		const isGone = cleared[0]?.t === "removeRule";
		const copy = copyOf(entry, copied, index + added + (isGone ? 0 : 1));
		// One that cannot follow stays where it is.
		if (copy.length === 0 && !cut) return [];
		added += copy.length - (isGone ? 1 : 0);
		return [...cleared, ...copy];
	});
}
