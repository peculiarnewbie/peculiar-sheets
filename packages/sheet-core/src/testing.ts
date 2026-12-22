import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initEngine } from "./engine";
import type { Workbook } from "./workbook";

export function initTestEngine(): Promise<void> {
	const wasm = import.meta.resolve("@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm");
	return initEngine(readFileSync(fileURLToPath(wasm)));
}

/** Everything a person could see in the top-left corner of each sheet, one line per fact. */
export function describeWorkbook(book: Workbook): string[] {
	const facts: string[] = [];
	for (const { id, name } of book.sheets()) {
		const plain = JSON.stringify(book.style(id, 200, 200));
		for (let row = 1; row <= 30; row++) {
			for (let col = 1; col <= 14; col++) {
				const text = book.content(id, row, col);
				const style = JSON.stringify(book.style(id, row, col));
				if (text !== "") facts.push(`${name}!${row},${col} = ${text}`);
				if (style !== plain) facts.push(`${name}!${row},${col} ~ ${style}`);
			}
			facts.push(`${name} row ${row}: ${Math.round(book.size(id, "row", row))}`);
		}
		for (let col = 1; col <= 14; col++) {
			facts.push(`${name} col ${col}: ${Math.round(book.size(id, "col", col))}`);
		}
		facts.push(`${name} ${JSON.stringify([id, book.frozen(id), book.merges(id)])}`);
		const { filter, charts, threads } = book.extras(id);
		for (const extra of [filter, ...charts, ...threads]) {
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
