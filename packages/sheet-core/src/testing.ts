import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initEngine } from "./engine";
import type { Workbook } from "./workbook";

export function initTestEngine(): Promise<void> {
	const wasm = import.meta.resolve("@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm");
	return initEngine(readFileSync(fileURLToPath(wasm)));
}

/** What the cells in the top-left corner of each sheet show, results of formulas included. */
export function shownIn(book: Workbook): string[] {
	const shown: string[] = [];
	for (const { id, name } of book.sheets()) {
		for (let row = 1; row <= 30; row++) {
			for (let col = 1; col <= 14; col++) {
				const text = book.displayText(id, row, col);
				if (text !== "") shown.push(`${name}!${row},${col}: ${text}`);
			}
		}
	}
	return shown;
}

/** Everything a person could see in the top-left corner of each sheet, one line per fact. */
export function describeWorkbook(book: Workbook): string[] {
	const facts: string[] = [describe(book.settings)];
	facts.push(...book.names().map(describe).sort());
	for (const { id, name } of book.sheets()) {
		const plain = JSON.stringify(book.style(id, 200, 200));
		for (let row = 1; row <= 30; row++) {
			for (let col = 1; col <= 14; col++) {
				const text = book.content(id, row, col);
				const style = JSON.stringify(book.style(id, row, col));
				if (text !== "") facts.push(`${name}!${row},${col} = ${text}`);
				if (style !== plain) facts.push(`${name}!${row},${col} ~ ${style}`);
				const link = book.link(id, row, col);
				if (link) facts.push(`${name}!${row},${col} -> ${describe(link)}`);
			}
			facts.push(`${name} row ${row}: ${Math.round(book.size(id, "row", row))}`);
		}
		for (let col = 1; col <= 14; col++) {
			facts.push(`${name} col ${col}: ${Math.round(book.size(id, "col", col))}`);
		}
		facts.push(`${name} ${JSON.stringify([id, book.frozen(id)])}`);
		facts.push(
			...book
				.merges(id)
				.map((area) => `${name} merged ${describe(area)}`)
				.sort(),
		);
		const { filter, charts, threads, rules } = book.extras(id);
		for (const extra of [filter, ...charts, ...threads, ...rules]) {
			if (extra) facts.push(`${name} ${describe(extra)}`);
		}
	}
	return facts;
}

/** JSON that does not depend on the order in which fields were set. */
function describe(value: object): string {
	return JSON.stringify(value, (_, held: unknown) =>
		typeof held === "object" && held !== null && !Array.isArray(held)
			? Object.fromEntries(Object.entries(held).sort(([a], [b]) => a.localeCompare(b)))
			: held,
	);
}
