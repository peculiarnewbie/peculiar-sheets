import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Window } from "happy-dom";
import type {
	SheetController,
	SheetOperation,
	SheetProps,
} from "../../../packages/spreadsheets/src/types";
import { rowId } from "../../../packages/spreadsheets/src/core/brands";
import type { BloodCommand } from "./binary-protocol";
import { type BloodEngineWasm, createBloodEngineWasm } from "./blood-wasm-client";
import { type BloodSheetStore, createBloodSheetStore } from "./blood-sheet-store";

// ── DOM and JSX, which Bun provides for neither Solid 2 nor this package ─────

const packageRequire = createRequire(
	new URL("../../../packages/spreadsheets/package.json", import.meta.url),
);
const { transform } = packageRequire("@solidjs/compiler") as {
	transform(code: string, options: object): { code: string };
};
Bun.plugin({
	name: "solid-2-jsx",
	setup(build) {
		build.onLoad({ filter: /packages[\\/]spreadsheets[\\/]src[\\/].*\.tsx$/ }, async ({ path }) => {
			const source = await Bun.file(path).text();
			const { code } = transform(source, {
				filename: path,
				generate: "dom",
				moduleName: "@solidjs/web",
			});
			return { contents: code, loader: "ts" };
		});
	},
});

const window = new Window({ url: "http://localhost/" });
const VIEWPORT = { width: 1000, height: 600 };
// happy-dom has no layout; give everything one size, so rows and columns show.
Object.defineProperties(window.HTMLElement.prototype, {
	getBoundingClientRect: { value: () => new window.DOMRect(0, 0, VIEWPORT.width, VIEWPORT.height) },
	offsetWidth: { get: () => VIEWPORT.width },
	offsetHeight: { get: () => VIEWPORT.height },
	clientWidth: { get: () => VIEWPORT.width },
	clientHeight: { get: () => VIEWPORT.height },
});
const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
const domGlobals: Record<string, unknown> = {
	window,
	document: window.document,
	navigator: window.navigator,
	requestAnimationFrame: window.requestAnimationFrame.bind(window),
	cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
};
for (const name of [
	"Node",
	"Element",
	"HTMLElement",
	"HTMLInputElement",
	"SVGElement",
	"DocumentFragment",
	"MutationObserver",
	"Event",
	"MouseEvent",
	"KeyboardEvent",
] as const) {
	domGlobals[name] = window[name];
}
for (const [name, value] of Object.entries(domGlobals)) {
	originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterAll(async () => {
	for (const [name, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
	await window.happyDOM.close();
});

const { cleanup, fireEvent, render } = await import("@solidjs/testing-library");
const { createComponent } = await import("@solidjs/web");
const { flush } = await import("solid-js");
const { Sheet } = await import("../../../packages/spreadsheets/src/Sheet");

// ── Helpers ──────────────────────────────────────────────────────────────────

const wasmBytes = await readFile(new URL("../out/ps_engine.wasm", import.meta.url));
const disposers: (() => void)[] = [];

afterEach(() => {
	cleanup();
	for (const dispose of disposers.splice(0).reverse()) dispose();
});

type Input = string | number | null;

function commandsFor(sheet: number, rows: Input[][]): BloodCommand[] {
	return rows.flatMap((values, row) =>
		values.flatMap((value, col): BloodCommand[] => {
			if (value === null) return [];
			return typeof value === "number"
				? [{ type: "SetCellI64", sheet, row, col, value }]
				: [{ type: "SetCellStr", sheet, row, col, value }];
		}),
	);
}

async function openStore(rows: Input[][]): Promise<BloodSheetStore> {
	const client = await createBloodEngineWasm(wasmBytes);
	const sheet = client.createSheet("Sheet1", rows.length, rows[0]?.length ?? 0).id;
	client.applyBatch(commandsFor(sheet, rows));
	const store = createBloodSheetStore(client, sheet);
	disposers.push(
		() => client.dispose(),
		() => store.dispose(),
	);
	return store;
}

function mount(backend: BloodSheetStore, colCount: number, props: Partial<SheetProps> = {}) {
	let controller: SheetController | undefined;
	const operations: SheetOperation[] = [];
	const { container } = render(() =>
		createComponent(Sheet, {
			data: [],
			columns: Array.from({ length: colCount }, (_, index) => ({
				id: `c${index}`,
				header: `C${index}`,
				width: 100,
			})),
			backend,
			ref: (value: SheetController) => {
				controller = value;
			},
			onOperation: (operation: SheetOperation) => {
				operations.push(operation);
			},
			...props,
		}),
	);
	flush();
	if (!controller) throw new Error("The sheet attached no controller.");
	const cell = (row: number, col: number) => {
		const element = container.querySelector<HTMLElement>(
			`.se-row[aria-rowindex="${row + 1}"] .se-cell[aria-colindex="${col + 1}"]`,
		);
		if (!element) throw new Error(`Cell ${row}:${col} is not rendered.`);
		return element;
	};
	const formulaBar = () => {
		const input = container.querySelector<HTMLInputElement>(".se-formula-bar__input");
		if (!input) throw new Error("There is no formula bar.");
		return input;
	};
	return {
		container,
		controller,
		operations,
		cell,
		formulaBar,
		text: (row: number, col: number) => cell(row, col).textContent,
		column: (col: number) =>
			[...container.querySelectorAll(`.se-cell[aria-colindex="${col + 1}"]`)].map(
				(element) => element.textContent,
			),
		select(row: number, col: number) {
			fireEvent.mouseDown(cell(row, col), { button: 0 });
			fireEvent.mouseUp(window.document as unknown as Document);
			flush();
		},
		/** Run a command and render its result. */
		act<T>(run: () => T): T {
			const result = run();
			flush();
			return result;
		},
	};
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("<Sheet backend={createBloodSheetStore(...)}>", () => {
	test("renders evaluated formulas from an empty data prop", async () => {
		const store = await openStore([
			[1, 2, "=A1+B1"],
			[10, 20, "=SUM(A1:A3)"],
			[100, 200, "=XLOOKUP(10, A1:A3, B1:B3)"],
			["text", null, "=1/0"],
		]);
		const sheet = mount(store, 3);
		expect(sheet.column(0)).toEqual(["1", "10", "100", "text"]);
		expect(sheet.column(2)).toEqual(["3", "111", "20", "#DIV/0!"]);
	});

	test("shows the formula in the bar and its value in the cell", async () => {
		const store = await openStore([[1, 2, "=A1+B1"]]);
		const sheet = mount(store, 3);
		expect(sheet.formulaBar().value).toBe("1");
		sheet.select(0, 2);
		expect(sheet.formulaBar().value).toBe("=A1+B1");
		expect(sheet.text(0, 2)).toBe("3");
		expect(sheet.controller.getRawCellValue(0, 2)).toBe("=A1+B1");
		expect(sheet.controller.getDisplayCellValue(0, 2)).toBe(3);
	});

	test("edits a formula in the inline editor", async () => {
		const store = await openStore([[1, 2, "=A1+B1"]]);
		const sheet = mount(store, 3);
		sheet.select(0, 2);
		fireEvent.dblClick(sheet.cell(0, 2));
		flush();
		const editor = sheet.container.querySelector<HTMLInputElement>(".se-cell-editor");
		if (!editor) throw new Error("The editor did not open.");
		expect(editor.value).toBe("=A1+B1");
		fireEvent.input(editor, { target: { value: "=A1*B1+40" } });
		fireEvent.keyDown(editor, { key: "Enter" });
		flush();
		expect(sheet.container.querySelector(".se-cell-editor")).toBeNull();
		expect(sheet.text(0, 2)).toBe("42");
		expect(sheet.operations).toMatchObject([
			{ type: "cell-edit", mutation: { oldValue: "=A1+B1", newValue: "=A1*B1+40" } },
		]);
	});

	test("controller edits update dependents, each as one undo step", async () => {
		const store = await openStore([
			[1, "=A1*10"],
			[2, "=SUM(A1:A3)"],
			[3, "=B1+B2"],
		]);
		const sheet = mount(store, 2);
		const { controller } = sheet;
		expect(sheet.column(1)).toEqual(["10", "6", "16"]);
		expect(controller.canUndo()).toBe(false);

		sheet.act(() => controller.setCellValue(0, 0, 5));
		expect(sheet.column(1)).toEqual(["50", "10", "60"]);
		sheet.act(() =>
			controller.setCellValues([
				{ row: 1, col: 0, value: 0 },
				{ row: 2, col: 0, value: 9 },
				{ row: 1, col: 0, value: 20 },
			]),
		);
		expect(sheet.column(1)).toEqual(["50", "34", "84"]);
		// Writing what is already there is not a step.
		sheet.act(() => controller.setCellValue(0, 0, 5));

		sheet.operations.length = 0;
		sheet.act(() => controller.undo());
		expect(sheet.column(0)).toEqual(["5", "2", "3"]);
		expect(sheet.column(1)).toEqual(["50", "10", "60"]);
		expect(sheet.operations).toMatchObject([
			{
				type: "batch-edit",
				mutations: [
					{ address: { row: 1, col: 0 }, columnId: "c0", oldValue: 20, newValue: 2 },
					{ address: { row: 2, col: 0 }, columnId: "c0", oldValue: 9, newValue: 3 },
				],
			},
		]);
		sheet.act(() => controller.undo());
		expect(sheet.column(1)).toEqual(["10", "6", "16"]);
		// The rows the sheet opened with are not undoable.
		expect(controller.canUndo()).toBe(false);
		sheet.act(() => controller.undo());
		expect(sheet.column(0)).toEqual(["1", "2", "3"]);

		sheet.act(() => controller.redo());
		sheet.act(() => controller.redo());
		expect(controller.canRedo()).toBe(false);
		expect(sheet.column(1)).toEqual(["50", "34", "84"]);
	});

	test("inserting and deleting rows shifts formulas, and undo restores both", async () => {
		const store = await openStore([
			[1, null],
			[2, "=A1+A2"],
			[3, "=SUM(A1:A3)"],
		]);
		const sheet = mount(store, 2);
		const { controller } = sheet;
		const formulas = () =>
			Array.from({ length: store.rowCount() }, (_, row) => controller.getRawCellValue(row, 1));
		const original = [null, "=A1+A2", "=SUM(A1:A3)"];

		sheet.act(() => controller.insertRows(1, 1));
		expect(sheet.column(0)).toEqual(["1", "", "2", "3"]);
		expect(sheet.column(1)).toEqual(["", "", "3", "6"]);
		expect(formulas()).toEqual([null, null, "=A1+A3", "=SUM(A1:A4)"]);
		sheet.act(() => controller.setCellValue(1, 0, 100));
		expect(sheet.column(1)).toEqual(["", "", "3", "106"]);

		sheet.act(() => controller.undo());
		sheet.act(() => controller.undo());
		expect(sheet.column(0)).toEqual(["1", "2", "3"]);
		expect(sheet.column(1)).toEqual(["", "3", "6"]);
		expect(formulas()).toEqual(original);

		sheet.act(() => controller.deleteRows(0, 1));
		expect(sheet.column(0)).toEqual(["2", "3"]);
		expect(sheet.column(1)).toEqual(["#REF!", "5"]);
		sheet.act(() => controller.undo());
		expect(sheet.column(1)).toEqual(["", "3", "6"]);
		expect(formulas()).toEqual(original);
		sheet.act(() => controller.redo());
		expect(sheet.column(1)).toEqual(["#REF!", "5"]);

		expect(sheet.operations.map(({ type }) => type)).toEqual([
			"row-insert",
			"cell-edit",
			"batch-edit",
			"row-delete",
			"row-delete",
			"row-insert",
			"row-delete",
		]);
	});

	test("row ids resolve to their row across structural changes", async () => {
		const store = await openStore([[1], [2], [3], [4]]);
		const sheet = mount(store, 1);
		const seen = new Set<string>(["missing", "0", ""]);
		const check = () => {
			const ids = store.rowIds();
			expect(ids).toHaveLength(store.rowCount());
			for (const id of ids) seen.add(id);
			for (const id of seen) {
				const position = ids.indexOf(rowId(id));
				expect(store.getPhysicalRowForRowId(rowId(id))).toBe(position < 0 ? null : position);
			}
			ids.forEach((id, row) => expect(store.getRowIdAtPhysicalRow(row)).toBe(id));
		};
		check();
		sheet.act(() => sheet.controller.insertRows(1, 2));
		check();
		sheet.act(() => sheet.controller.deleteRows(0, 1));
		check();
		sheet.act(() => store.reorderRows([...store.rowIds()].reverse()));
		check();
		expect(sheet.column(0)).toEqual(["4", "3", "2", "", ""]);
		for (const direction of ["undo", "undo", "undo", "redo", "redo", "redo"] as const) {
			sheet.act(() => sheet.controller[direction]());
			check();
		}
		// An edit or a resize keeps the array, so row order is not recomputed.
		const ids = store.rowIds();
		store.setCell(0, 0, 40);
		store.setRowHeight(ids[0] ?? rowId(""), 60);
		expect(store.rowIds()).toBe(ids);
	});

	test("mutation sort reorders rows by evaluated values", async () => {
		const store = await openStore([
			[3, "=A1*-1"],
			[1, "=A2*-1"],
			[2, "=A3*-1"],
		]);
		const sheet = mount(store, 2, { sortBehavior: "mutation" });
		const header = sheet.container.querySelector<HTMLElement>(
			'.se-header-cell[data-col-index="1"]',
		);
		if (!header) throw new Error("Header missing");
		fireEvent.contextMenu(header);
		flush();
		const item = [...sheet.container.ownerDocument.querySelectorAll<HTMLElement>("*")].find(
			(element) => element.children.length === 0 && element.textContent === "Sort A-Z",
		);
		if (!item) throw new Error("Sort menu item missing");
		fireEvent.mouseDown(item);
		fireEvent.click(item);
		flush();
		expect(sheet.column(1)).toEqual(["-3", "-2", "-1"]);
		expect(sheet.controller.getRawCellValue(0, 1)).toBe("=A1*-1");
		sheet.act(() => sheet.controller.undo());
		expect(sheet.column(1)).toEqual(["-3", "-1", "-2"]);
		expect(sheet.operations.map(({ type }) => type)).toEqual(["row-reorder", "row-reorder"]);
	});

	test.each(["onEnd", "onChange"] as const)("an %s resize is one undo step", async (resizeMode) => {
		const store = await openStore([[1], [2]]);
		const resized: number[] = [];
		const sheet = mount(store, 1, {
			resizeMode,
			onColumnResize: (_, width) => {
				resized.push(width);
			},
		});
		const document = sheet.container.ownerDocument;
		const drag = async (selector: string, axis: "clientX" | "clientY") => {
			const handle = sheet.container.querySelector<HTMLElement>(selector);
			if (!handle) throw new Error(`${selector} missing`);
			fireEvent.mouseDown(handle, { button: 0, [axis]: 0 });
			flush();
			for (const offset of [10, 20, 30]) {
				fireEvent.mouseMove(document, { [axis]: offset });
				await new Promise((resolve) => requestAnimationFrame(resolve));
				flush();
			}
			fireEvent.mouseUp(document);
			flush();
		};
		const [firstRow] = store.rowIds();
		if (firstRow === undefined) throw new Error("Row missing");

		await drag(".se-resize-handle", "clientX");
		expect(store.columnWidths().get(0)).toBe(130);
		await drag(".se-row-resize-handle", "clientY");
		expect(store.rowHeights().get(firstRow)).toBe(58);

		sheet.act(() => sheet.controller.undo());
		expect(store.rowHeights().size).toBe(0);
		sheet.act(() => sheet.controller.undo());
		expect(store.columnWidths().size).toBe(0);
		expect(store.canUndo()).toBe(false);
		expect(resized).toEqual([130, 100]);
		sheet.act(() => sheet.controller.redo());
		expect(store.columnWidths().get(0)).toBe(130);
	});

	test("pasted formulas and cleared cells go to the engine", async () => {
		const store = await openStore([
			[1, null],
			[2, null],
		]);
		const sheet = mount(store, 2);
		sheet.select(0, 1);
		const grid = sheet.container.querySelector<HTMLElement>(".se-grid");
		if (!grid) throw new Error("Grid missing");
		const paste = new window.Event("paste", { bubbles: true, cancelable: true });
		Object.assign(paste, { clipboardData: { getData: () => "=A1*2\n=A2*2" } });
		grid.dispatchEvent(paste as unknown as Event);
		flush();
		expect(sheet.column(1)).toEqual(["2", "4"]);
		fireEvent.keyDown(grid, { key: "Delete" });
		flush();
		expect(sheet.column(1)).toEqual(["", "4"]);
		expect(store.getCellValue(0, 1)).toBeNull();
	});

	test("the fill handle copies formulas with shifted references", async () => {
		const store = await openStore([
			[1, "=A1*$A$1"],
			[2, null],
			[3, null],
		]);
		const sheet = mount(store, 2);
		sheet.select(0, 1);
		const handle = sheet.container.querySelector<HTMLElement>(".se-fill-handle");
		if (!handle) throw new Error("Fill handle missing");
		const document = sheet.container.ownerDocument;
		fireEvent.mouseDown(handle, { button: 0 });
		flush();
		// Past the row gutter and column A, and past both header rows, to row 3.
		fireEvent.mouseMove(document, { clientX: 48 + 150, clientY: 64 + 28 * 2 + 14 });
		await new Promise((resolve) => requestAnimationFrame(resolve));
		flush();
		fireEvent.mouseUp(document);
		flush();
		expect(sheet.column(1)).toEqual(["1", "2", "3"]);
		expect(store.getCellValue(2, 1)).toBe("=A3*$A$1");
		sheet.act(() => sheet.controller.undo());
		expect(sheet.column(1)).toEqual(["1", "", ""]);
	});

	test("the editor closes when the backend finds nothing to change", async () => {
		const store = await openStore([[null]]);
		const sheet = mount(store, 1, {
			columns: [{ id: "c0", header: "C0", parseValue: (text) => text }],
		});
		sheet.act(() => sheet.controller.startEditing(0, 0));
		sheet.act(() => sheet.controller.commitActiveEditor());
		expect(sheet.controller.getEditorText()).toBeNull();
		expect(sheet.operations).toEqual([]);
	});

	test("a failed write leaves the sheet and its editor as they were", async () => {
		const store = await openStore([[1, "=A1"]]);
		const sheet = mount(store, 2);
		const failure = spyOn(store.client, "applyBatch").mockImplementation(() => {
			throw new Error("engine trapped");
		});
		sheet.act(() => sheet.controller.setCellValue(0, 0, 2));
		sheet.act(() => sheet.controller.insertRows(0, 1));
		sheet.act(() => sheet.controller.startEditing(0, 0));
		sheet.act(() => sheet.controller.setActiveEditorValue("7"));
		sheet.act(() => sheet.controller.commitActiveEditor());
		expect(sheet.controller.getEditorText()).toBe("7");
		expect(sheet.operations).toEqual([]);
		expect(sheet.controller.canUndo()).toBe(false);
		failure.mockRestore();
		sheet.act(() => sheet.controller.commitActiveEditor());
		expect(sheet.column(1)).toEqual(["7"]);
	});

	test("rejects a formula engine or workbook next to a backend", async () => {
		const store = await openStore([[1]]);
		expect(() => mount(store, 1, { formulaEngine: { instance: {} } })).toThrow(/backend/);
	});

	test("renders 50,000 rows through a few block reads", async () => {
		const client = await createBloodEngineWasm(wasmBytes);
		const id = client.createSheet("Big", 50_000, 4).id;
		client.bulkLoadI64(
			id,
			50_000,
			4,
			BigInt64Array.from({ length: 200_000 }, (_, i) => BigInt(i)),
		);
		const store = createBloodSheetStore(client, id);
		disposers.push(
			() => client.dispose(),
			() => store.dispose(),
		);
		const sheet = mount(store, 4);
		expect(sheet.column(0).slice(0, 2)).toEqual(["0", "4"]);
		expect(sheet.column(0).length).toBeLessThan(100);

		const reads = spyOn(client, "readViewport");
		const displays = spyOn(client, "getCellDisplay");
		sheet.act(() => sheet.controller.setCellValue(0, 0, 7));
		expect(sheet.text(0, 0)).toBe("7");
		expect(reads.mock.calls.length).toBeLessThanOrEqual(4);
		// Nothing reads more than one block of cells at a time.
		for (const [, , rowCount, , colCount] of reads.mock.calls) {
			expect(rowCount * colCount).toBeLessThanOrEqual(32 * 32);
		}
		expect(displays).not.toHaveBeenCalled();
	});
});

describe("createBloodSheetStore", () => {
	const two = async (): Promise<[BloodEngineWasm, BloodSheetStore, BloodSheetStore]> => {
		const first = await openStore([[1]]);
		const { client } = first;
		const other = client.createSheet("Other", 1, 1).id;
		client.applyBatch(commandsFor(other, [["=Sheet1!A1*2"]]));
		const second = createBloodSheetStore(client, other);
		disposers.push(() => second.dispose());
		return [client, first, second];
	};

	test("stores on one workbook share its history", async () => {
		const [, first, second] = await two();
		// The batch above was made on the client after `first` existed.
		expect(first.undo()).toEqual({ type: "other" });
		expect(first.redo()).toEqual({ type: "other" });

		first.setCell(0, 0, 5);
		expect(second.getDisplayValue(0, 0)).toBe(10);
		second.setColumnWidth(0, 200);
		expect(first.undo()).toEqual({ type: "other" });
		expect(second.columnWidths().size).toBe(0);
		expect(second.undo()).toEqual({ type: "other" });
		expect(second.getDisplayValue(0, 0)).toBe(2);
		expect(first.redo()).toEqual({
			type: "cells",
			changes: [{ row: 0, col: 0, oldValue: 1, newValue: 5 }],
		});
	});

	test("recovers when the client's own undo is used", async () => {
		const store = await openStore([[1]]);
		store.setCell(0, 0, 2);
		// Undo the edit and then the batch that filled the sheet.
		store.client.undo();
		store.client.undo();
		expect(store.undo()).toBeNull();
		expect(store.canUndo()).toBe(false);
		store.setCell(0, 0, 3);
		expect(store.undo()?.type).toBe("cells");
		expect(store.canUndo()).toBe(false);
	});

	test("a bulk load is shown and is not undoable", async () => {
		const store = await openStore([[1], [2]]);
		store.setCell(0, 0, 9);
		store.client.bulkLoadI64(store.sheetId, 2, 1, BigInt64Array.of(7n, 8n));
		expect(store.getCellValue(1, 0)).toBe(8);
		expect(store.canUndo()).toBe(false);
	});

	test("undoing a write below the last row removes the rows it added", async () => {
		const store = await openStore([[1]]);
		store.setCell(3, 0, 4);
		expect(store.rowIds()).toHaveLength(4);
		expect(store.undo()).toEqual({
			type: "cells",
			changes: [{ row: 3, col: 0, oldValue: 4, newValue: null }],
		});
		expect(store.rowIds()).toHaveLength(1);
		store.redo();
		expect(store.getCellValue(3, 0)).toBe(4);
	});

	test("ignores mutations that change nothing", async () => {
		const store = await openStore([["=1+1"], [2]]);
		expect(store.setCells([{ row: 0, col: 0, value: "=1+1" }])).toBe(false);
		expect(store.setCells([])).toBe(false);
		expect(store.insertRows(0, 0)).toBe(false);
		expect(store.deleteRows(2, 1)).toBe(false);
		expect(store.reorderRows([rowId("1"), rowId("1")])).toBe(false);
		expect(store.canUndo()).toBe(false);
	});
});
