import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
	createIronCalcFormulaEngine,
	type IronCalcFormulaEngine,
} from "../../packages/peculiar-sheets-ironcalc/src/index";
import { physicalRow, type RowId, rowId } from "../../packages/spreadsheets/src/core/brands";
import { Sheet } from "../../packages/spreadsheets/src/Sheet";
import type {
	CellMutation,
	CellValue,
	ColumnDef,
	SheetController,
} from "../../packages/spreadsheets/src/types";
import { createWorkbookCoordinator } from "../../packages/spreadsheets/src/workbook/coordinator";

const wasm = readFile(
	resolve(
		import.meta.dirname,
		"../../packages/peculiar-sheets-ironcalc/node_modules/@ironcalc/wasm/wasm_bg.wasm",
	),
);

const columns: ColumnDef[] = [
	{ id: "a", header: "A", editable: true },
	{ id: "b", header: "B", editable: true },
];

let engine: IronCalcFormulaEngine | undefined;
afterEach(() => {
	cleanup();
	engine?.dispose?.();
	engine = undefined;
});

interface HostOptions {
	/** Host keeps its own copy of ordinary edits, as controlled hosts do. */
	mirrorsEdits: boolean;
	/** Host names its rows, which makes the sheet reconcile by identity. */
	namesRows: boolean;
}

/** Two sheets sharing one workbook, with a host that follows the README. */
async function mountWorkbook(options: HostOptions, initial: Record<string, CellValue[][]>) {
	engine = await createIronCalcFormulaEngine({ wasm });
	const workbook = createWorkbookCoordinator({ engine });
	const controllers = new Map<string, SheetController>();
	const grids = new Map<string, HTMLElement>();
	const sheets = Object.entries(initial).map(([key, cells]) => {
		const [data, setData] = createSignal<CellValue[][]>(cells);
		let nextId = cells.length;
		const [ids, setIds] = createSignal<RowId[]>(cells.map((_, index) => rowId(`${key}-${index}`)));
		const binding = workbook.bindSheet({ sheetKey: key, formulaName: key });
		return { key, data, setData, ids, setIds, binding, newId: () => rowId(`${key}-${nextId++}`) };
	});
	workbook.subscribe((change) => {
		for (const snapshot of change.snapshots) {
			const sheet = sheets.find((entry) => entry.key === snapshot.sheetKey);
			if (!sheet) continue;
			sheet.setData(snapshot.cells);
			sheet.setIds((previous) =>
				snapshot.cells.map((_, index) => previous[index] ?? sheet.newId()),
			);
		}
	});
	render(() => (
		<>
			{sheets.map((sheet) => {
				const mirror = (mutations: CellMutation[]) =>
					sheet.setData((previous) => {
						const next = previous.map((row) => [...row]);
						for (const { address, newValue } of mutations) {
							const row = next[address.row];
							if (row) row[address.col] = newValue;
						}
						return next;
					});
				return (
					<Sheet
						ariaLabel={sheet.key}
						data={sheet.data()}
						columns={columns}
						workbook={sheet.binding}
						{...(options.namesRows ? { rowIds: sheet.ids() } : {})}
						ref={(value) => controllers.set(sheet.key, value)}
						onOperation={(operation) => {
							if (!options.mirrorsEdits) return;
							if (operation.type === "cell-edit") mirror([operation.mutation]);
							if (operation.type === "batch-edit") mirror(operation.mutations);
						}}
					/>
				);
			})}
		</>
	));
	flush();
	for (const grid of document.querySelectorAll<HTMLElement>("[role=grid]")) {
		grids.set(grid.getAttribute("aria-label") ?? "", grid);
	}
	const sheet = (key: string) => {
		const controller = controllers.get(key);
		const grid = grids.get(key);
		const entry = sheets.find((candidate) => candidate.key === key);
		if (!controller || !grid || !entry) throw new Error(`Sheet ${key} is not mounted`);
		const press = (init: { key: string; ctrlKey: boolean; shiftKey?: boolean }) => {
			fireEvent.keyDown(grid, init);
			flush();
		};
		return {
			controller,
			read: () =>
				entry.data().map((_, row) => columns.map((_, col) => controller.getRawCellValue(row, col))),
			type: (row: number, col: number, value: CellValue) => {
				controller.setCellValue(row, col, value);
				flush();
			},
			insertRow: (at: number) => {
				controller.insertRows(at, 1);
				flush();
			},
			deleteRow: (at: number) => {
				controller.deleteRows(at, 1);
				flush();
			},
			undo: () => press({ key: "z", ctrlKey: true }),
			redo: () => press({ key: "y", ctrlKey: true }),
		};
	};
	return { workbook, sheet };
}

const hosts: Array<[string, HostOptions]> = [
	["a host that mirrors edits", { mirrorsEdits: true, namesRows: false }],
	["a host that only follows the workbook", { mirrorsEdits: false, namesRows: false }],
	["a host that names its rows", { mirrorsEdits: true, namesRows: true }],
];

describe.each(hosts)("workbook undo with %s", (_, options) => {
	it("undoes typing before the row insert it came after, and redoes both", async () => {
		const { sheet } = await mountWorkbook(options, {
			Main: [
				[1, "=A1*2"],
				[2, "=A2*2"],
			],
		});
		const main = sheet("Main");
		const original = main.read();
		main.insertRow(1);
		const inserted = main.read();
		expect(inserted).toEqual([
			[1, "=A1*2"],
			[null, null],
			[2, "=A3*2"],
		]);
		main.type(1, 0, "typed");
		const typed = main.read();

		main.undo();
		expect(main.read()).toEqual(inserted);
		main.undo();
		expect(main.read()).toEqual(original);
		main.redo();
		expect(main.read()).toEqual(inserted);
		main.redo();
		expect(main.read()).toEqual(typed);
		main.undo();
		main.undo();
		expect(main.read()).toEqual(original);
	});

	it("keeps edits made before and after a row change in order", async () => {
		const { sheet } = await mountWorkbook(options, {
			Main: [
				[1, null],
				[2, null],
				[3, null],
			],
		});
		const main = sheet("Main");
		const states = [main.read()];
		main.type(2, 1, "before");
		states.push(main.read());
		main.deleteRow(0);
		states.push(main.read());
		main.type(1, 1, "after");
		states.push(main.read());
		expect(states[3]).toEqual([
			[2, null],
			[3, "after"],
		]);

		for (const expected of [states[2], states[1], states[0]]) {
			main.undo();
			expect(main.read()).toEqual(expected);
		}
		for (const expected of [states[1], states[2], states[3]]) {
			main.redo();
			expect(main.read()).toEqual(expected);
		}
	});

	it("does not let redo overwrite something typed after the undo", async () => {
		const { sheet, workbook } = await mountWorkbook(options, {
			Main: [
				[1, null],
				[2, null],
			],
		});
		const main = sheet("Main");
		main.insertRow(0);
		main.undo();
		main.type(0, 1, "typed");
		main.redo();
		expect(main.read()).toEqual([
			[1, "typed"],
			[2, null],
		]);
		expect(main.controller.canRedo()).toBe(false);
		expect(workbook.canRedo()).toBe(false);
	});

	it("keeps later edits in another sheet when a row change is undone", async () => {
		const { sheet } = await mountWorkbook(options, {
			Main: [
				[1, null],
				[2, null],
			],
			Linked: [["=Main!A2", null]],
			Plain: [["x", null]],
		});
		const main = sheet("Main");
		const linked = sheet("Linked");
		const plain = sheet("Plain");
		main.insertRow(0);
		linked.type(0, 1, "=Main!A3*10");
		plain.type(0, 1, "kept");

		main.undo();
		expect(main.read()).toEqual([
			[1, null],
			[2, null],
		]);
		expect(linked.read()).toEqual([["=Main!A2", "=Main!A2*10"]]);
		expect(linked.controller.getDisplayCellValue(0, 1)).toBe(20);
		expect(plain.read()).toEqual([["x", "kept"]]);

		main.redo();
		expect(linked.read()).toEqual([["=Main!A3", "=Main!A3*10"]]);
		expect(plain.read()).toEqual([["x", "kept"]]);
		plain.undo();
		expect(plain.read()).toEqual([["x", null]]);
		linked.undo();
		expect(linked.read()).toEqual([["=Main!A3", null]]);
	});

	it("keeps later edits when the host undoes through the workbook itself", async () => {
		const { sheet, workbook } = await mountWorkbook(options, {
			Main: [
				[1, null],
				[2, null],
			],
		});
		const main = sheet("Main");
		main.insertRow(0);
		main.type(2, 1, "=A3+1");
		workbook.undo();
		flush();
		expect(main.read()).toEqual([
			[1, null],
			[2, "=A2+1"],
		]);
		main.undo();
		expect(main.read()).toEqual([
			[1, null],
			[2, null],
		]);
		main.redo();
		expect(main.read()).toEqual([
			[1, null],
			[2, "=A2+1"],
		]);
	});

	it("brings back text from an inserted row, and references to it", async () => {
		const { sheet, workbook } = await mountWorkbook(options, {
			Main: [
				[1, null],
				[2, null],
			],
			Linked: [[null, null]],
		});
		const main = sheet("Main");
		const linked = sheet("Linked");
		main.insertRow(1);
		main.type(1, 0, 7);
		linked.type(0, 0, "=Main!A2");
		const edited = [main.read(), linked.read()];

		workbook.undo();
		flush();
		expect(main.read()).toEqual([
			[1, null],
			[2, null],
		]);
		expect(linked.read()).toEqual([["=#REF!", null]]);
		workbook.redo();
		flush();
		expect([main.read(), linked.read()]).toEqual(edited);

		linked.undo();
		expect(linked.read()).toEqual([[null, null]]);
		linked.redo();
		expect([main.read(), linked.read()]).toEqual(edited);
	});

	it("sorts, and keeps later edits when the sort is undone elsewhere", async () => {
		const { sheet, workbook } = await mountWorkbook(options, {
			Main: [
				["cherry", null],
				["apple", null],
				["banana", null],
			],
			Other: [[null, null]],
		});
		const main = sheet("Main");
		workbook.setRowOrder("Main", [2, 0, 1].map(physicalRow));
		flush();
		expect(main.read().map(([name]) => name)).toEqual(["apple", "banana", "cherry"]);
		main.type(0, 1, "=A1");

		sheet("Other").undo();
		expect(main.read()).toEqual([
			["cherry", null],
			["apple", "=A2"],
			["banana", null],
		]);
		main.undo();
		expect(main.read()).toEqual([
			["cherry", null],
			["apple", null],
			["banana", null],
		]);
	});

	it("steps through random edits and row changes exactly", async () => {
		const { sheet } = await mountWorkbook(options, {
			Main: [
				[1, "=A1*2"],
				[2, "=SUM(A1:A3)"],
				[3, "=A1"],
			],
		});
		const main = sheet("Main");
		let seed = 7;
		const pick = (count: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return (seed >> 8) % count;
		};
		const states = [main.read()];
		let position = 0;
		for (let step = 0; step < 150; step += 1) {
			const action = pick(8);
			const rowCount = main.read().length;
			if (action < 4) {
				if (action < 2) main.type(pick(rowCount), pick(2), `=A${pick(rowCount) + 1}+${step}`);
				else if (action === 2 || rowCount < 3) main.insertRow(pick(rowCount));
				else main.deleteRow(pick(rowCount));
				position += 1;
				states.splice(position, states.length, main.read());
			} else if (action < 6) {
				main.undo();
				position = Math.max(0, position - 1);
			} else {
				main.redo();
				position = Math.min(states.length - 1, position + 1);
			}
			expect(main.read()).toEqual(states[position] ?? []);
		}
	});
});
