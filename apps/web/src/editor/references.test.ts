import { beforeAll, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initEngine } from "@peculiarnewbie/sheet-core";
import { colorReferences, colorText, referenceAt } from "./references";

beforeAll(() =>
	initEngine(
		readFileSync(fileURLToPath(import.meta.resolve("@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm"))),
	),
);

const SHEETS = [
	{ id: 1, name: "Main" },
	{ id: 2, name: "Other" },
];
const colors = (text: string) =>
	colorReferences(text, 1, SHEETS).map(({ place }) => [place.sheet, place.color]);

it("gives every place its own colour, however it is written", () => {
	const [first, second, again, elsewhere] = colors("=A1+B2+$a$1+Other!A1");
	expect(first).toEqual(again);
	expect(new Set([first, second, elsewhere].map((entry) => entry?.[1])).size).toBe(3);
	expect([first, second, elsewhere].map((entry) => entry?.[0])).toEqual([1, 1, 2]);
	expect(colors("=main!A1+A1")[0]).toEqual(colors("=main!A1+A1")[1]);
	expect(colors("=Missing!A1")).toEqual([]);
});

it("colours names like the cells they stand for", () => {
	const names = [
		{ name: "price", formula: "Main!$A$1:$A$9" },
		{ name: "price", scope: 2, formula: "Other!$C$1" },
		{ name: "tax", formula: "0.19" },
	];
	const formula = "=SUM(Price;A1:A9)*tax+price(1,5)";
	const [first, second, ...rest] = colorReferences(formula, 1, SHEETS, names);
	expect(formula.slice(first?.start, first?.end)).toBe("Price");
	expect(first?.place).toBe(second?.place as never);
	expect(rest).toEqual([]);
	const [other] = colorReferences("=price", 2, SHEETS, names);
	expect(other?.place).toMatchObject({ sheet: 2, area: { row: 1, col: 3 } });
});

it("knows which reference the caret is at", () => {
	const references = colorReferences("=C7+B10", 1, SHEETS);
	const at = [0, 1, 3, 4, 7].map((caret) => referenceAt(references, caret));
	const [first, second] = references;
	expect(at).toEqual([undefined, first, first, second, second]);
});

it("splits the text into coloured parts without changing it", () => {
	const text = "=C7+SUM(B10, 2)";
	const references = colorReferences(text, 1, SHEETS);
	const parts = colorText(text, references);
	expect(parts.map((part) => part.text).join("")).toBe(text);
	expect(parts.filter((part) => part.color).map((part) => part.text)).toEqual(["C7", "B10"]);
	const marked = colorText(text, references, referenceAt(references, 11));
	expect(marked.filter((part) => part.isCurrent).map((part) => part.text)).toEqual(["B10"]);
	expect(colorText("plain", [])).toEqual([{ text: "plain" }]);
	expect(colorText("", [])).toEqual([]);
});
