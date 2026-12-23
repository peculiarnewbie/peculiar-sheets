import { beforeAll, describe, expect, it } from "bun:test";
import { type CellInput, localeOf, type RuleInput, Workbook } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import {
	CONDITION_IDS,
	CONDITIONS,
	type Condition,
	conditionOf,
	describeRule,
	EMPTY,
	pointOf,
	readValue,
	ruleOf,
	SCALES,
	scaleOf,
	scalePoints,
	showValue,
} from "./conditions";

beforeAll(initTestEngine);

const look = { fill: { color: "#00ff00" } };

describe("values to compare with", () => {
	it.each([
		["en", "5", "=5"],
		["en", "-1,234.5", "=-1234.5"],
		["en", "$1,200", "=1200"],
		["en", "12.5%", "=12.5%"],
		["en", "1/31/2026", "=DATE(2026,1,31)"],
		["en", "true", "=TRUE"],
		["en", 'say "hi"', '="say ""hi"""'],
		["en", "'5", '="5"'],
		["en", "=$B$1*2", "=$B$1*2"],
		["de", "1.234,5", "=1234.5"],
		["de", "31.1.2026", "=DATE(2026,1,31)"],
		["de", "12,5%", "=12.5%"],
		["de", "1.234,50 €", "=1234.5"],
		["de", "=SUMME", "=SUMME"],
		["de", "=SUM(A1;1,5)", "=SUM(A1,1.5)"],
		["de", "erledigt", '="erledigt"'],
	])("in %s: %s", (id, typed, formula) => {
		const locale = localeOf(id);
		expect(readValue(typed, locale)).toBe(formula);
		// What it shows means the same when it is saved again.
		expect(readValue(showValue(formula, locale), locale)).toBe(formula);
	});

	it("are shown as people there write them", () => {
		const de = localeOf("de");
		const shown = ["=1234.5", "=DATE(2026,1,31)", '="5"', "=TRUE", "=SUM(A1,1.5)"];
		expect(shown.map((formula) => showValue(formula, de))).toEqual([
			"1234,5",
			"31.1.2026",
			"'5",
			"TRUE",
			"=SUM(A1;1,5)",
		]);
	});
});

describe("conditions", () => {
	const filled: Partial<Record<keyof typeof CONDITIONS, string>> = {
		formula: "=A1>5",
		top: "10%",
		bottom: "3",
		before: "1/31/2026",
		after: "1/31/2026",
	};
	it("read their own rules, and the engine takes them all", () => {
		const locale = localeOf("en");
		const book = Workbook.create("t");
		for (const id of CONDITION_IDS) {
			const { values } = CONDITIONS[id];
			const first = values > 0 ? (filled[id] ?? "7") : "";
			const condition = { ...EMPTY, id, first, second: values > 1 ? "9" : "" };
			const rule = ruleOf(condition, look, locale);
			if (typeof rule === "string") throw new Error(`${id}: ${rule}`);
			expect(conditionOf(rule, locale)).toEqual(condition);
			expect(describeRule(rule, locale)).toStartWith(CONDITIONS[id].label);
			const areas = [{ row: 1, col: 1, rows: 3, cols: 1 }];
			book.apply([{ t: "rule", sheet: 1, rule: { id, areas, rule } }]);
		}
		const kept = Workbook.load(book.snapshot()).extras(1).rules;
		expect(kept.map(({ id }) => id)).toEqual([...CONDITION_IDS]);
	});

	it("colour the cells they are about", () => {
		const cells: CellInput[] = [
			[1, 1, "Done"],
			[2, 1, "done"],
			[3, 1, "not done"],
			[4, 1, "7"],
			[5, 1, "1/31/2026"],
			[6, 1, "7"],
		];
		const matching = (condition: Partial<Condition>) => {
			const book = Workbook.create("t");
			const rule = ruleOf({ ...EMPTY, ...condition }, look, localeOf("en"));
			if (typeof rule === "string") throw new Error(rule);
			const areas = [{ row: 1, col: 1, rows: 7, cols: 1 }];
			book.apply([
				{ t: "input", sheet: 1, cells },
				{ t: "rule", sheet: 1, rule: { id: "a", areas, rule } },
			]);
			return [1, 2, 3, 4, 5, 6, 7].filter((row) => book.shownStyle(1, row, 1).fill.color);
		};
		expect(matching({ id: "equal", first: "Done" })).toEqual([1, 2]);
		expect(matching({ id: "notEqual", first: "Done" })).toEqual([3, 4, 5, 6]);
		expect(matching({ id: "exactly", first: "Done" })).toEqual([1, 2]);
		expect(matching({ id: "begins", first: "not" })).toEqual([3]);
		expect(matching({ id: "greater", first: "6" })).toEqual([4, 5, 6]);
		expect(matching({ id: "after", first: "1/30/2026" })).toEqual([5]);
		expect(matching({ id: "between", first: "7", second: "1" })).toEqual([4, 6]);
		expect(matching({ id: "duplicate" })).toEqual([1, 2, 4, 6]);
		expect(matching({ id: "blank" })).toEqual([7]);
		expect(matching({ id: "formula", first: '=LEFT(A1,3)="not"' })).toEqual([3]);
	});

	it("say what is missing", () => {
		const problem = (condition: Partial<Condition>, id = "en") =>
			ruleOf({ ...EMPTY, ...condition }, look, localeOf(id));
		expect(problem({ id: "greater", first: " " })).toBe("Write what to compare the cells with.");
		expect(problem({ id: "between", first: "1" })).toBe("Write both values.");
		expect(problem({ id: "top", first: "many" })).toBe("Write how many, such as 10 or 10%.");
		expect(problem({ id: "before", first: "soon" }, "de")).toBe("Write a date, such as 31.1.2026.");
		expect(problem({ id: "before", first: "=TODAY()" })).toMatchObject({ formula: "=TODAY()" });
	});

	it("describe rules in the document's locale", () => {
		const rule: RuleInput = {
			type: "CellIs",
			operator: "Between",
			formula: "=1.5",
			formula2: "=1000",
			format: look,
			stop_if_true: false,
		};
		expect(describeRule(rule, localeOf("de"))).toBe("Is between 1,5 and 1000");
		const bars = { type: "DataBar" } as RuleInput;
		expect(describeRule(bars, localeOf("de"))).toBe("Data bars");
	});
});

describe("colour scales", () => {
	const hex = (color: unknown) => (typeof color === "string" ? color : undefined);
	it("read their own rules", () => {
		const de = localeOf("de");
		for (const colors of SCALES) {
			const points = scalePoints(colors);
			const rule = scaleOf(points, de);
			if (typeof rule === "string") throw new Error(rule);
			expect(rule.thresholds.map((threshold) => pointOf(threshold, de, hex))).toEqual(points);
		}
		const number = { kind: "Number", value: "1,5", color: "#ffffff" } as const;
		const rule = scaleOf([number, { ...number, kind: "Percent", value: "90" }], de);
		expect(rule).toMatchObject({
			thresholds: [{ cfvo: { Number: 1.5 } }, { cfvo: { Percent: 90 } }],
		});
	});

	it("need numbers", () => {
		const point = { kind: "Number", value: "", color: "#ffffff" } as const;
		expect(scaleOf([point], localeOf("en"))).toBe("Write a number for each point.");
		const far = { ...point, kind: "Percent", value: "120" } as const;
		expect(scaleOf([far], localeOf("en"))).toBe("Percentages go from 0 to 100.");
	});
});
