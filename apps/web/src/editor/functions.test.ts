import { beforeAll, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initEngine, Workbook } from "@peculiarnewbie/sheet-core";
import { expectsReference, FUNCTIONS, functionPrefix, suggest } from "./functions";

beforeAll(() =>
	initEngine(
		readFileSync(fileURLToPath(import.meta.resolve("@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm"))),
	),
);

it("only suggests functions the engine has", () => {
	const book = Workbook.create("t");
	book.apply([
		{
			t: "input",
			sheet: 1,
			cells: FUNCTIONS.map((name, index) => [index + 1, 1, `=${name}()`]),
		},
	]);
	const missing = FUNCTIONS.filter((_, index) => {
		// A known function is stored in upper case; an unknown one is lowered.
		const stored = book.content(1, index + 1, 1);
		return stored !== stored.toUpperCase() || book.displayText(1, index + 1, 1) === "#NAME?";
	});
	expect(missing).toEqual([]);
});

it("finds the name being typed", () => {
	expect(functionPrefix("=su", 3)).toBe("su");
	expect(functionPrefix("=A1+su", 6)).toBe("su");
	expect(functionPrefix('="su', 4)).toBe("");
	expect(functionPrefix("=Sheet1!su", 10)).toBe("");
	expect(functionPrefix("su", 2)).toBe("");
	expect(functionPrefix("=A1*prix_été", 12)).toBe("prix_été");
	expect(functionPrefix("=A1*9", 5)).toBe("");
});

it("suggests names before functions, and nothing after a complete name", () => {
	const texts = (prefix: string) => suggest(prefix, ["Summer", "price"]).map(({ text }) => text);
	expect(texts("sum").slice(0, 2)).toEqual(["Summer", "SUM"]);
	expect(texts("pri")).toEqual(["price", "PRICE"]);
	expect(texts("PRICE")).toEqual([]);
	expect(texts("")).toEqual([]);
});

it("knows where a reference fits", () => {
	expect(expectsReference("=", 1)).toBe(true);
	expect(expectsReference("=SUM(", 5)).toBe(true);
	expect(expectsReference("=SUM(A1;", 8)).toBe(true);
	expect(expectsReference("=A1", 3)).toBe(false);
	expect(expectsReference("a+", 2)).toBe(false);
});
