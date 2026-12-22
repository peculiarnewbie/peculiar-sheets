import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "../../packages/spreadsheets/src/Sheet";
import type {
	CellValue,
	ColumnDef,
	Selection,
	SheetController,
	SheetOperation,
} from "../../packages/spreadsheets/src/types";

// Pinned columns are drawn even though happy-dom has no layout.
const columns: ColumnDef[] = ["a", "b", "c"].map((id) => ({
	id,
	header: id.toUpperCase(),
	editable: true,
	width: 100,
	pinned: "left",
}));

let clipboard = "";
beforeEach(() => {
	clipboard = "";
	vi.stubGlobal("navigator", {
		...navigator,
		clipboard: {
			writeText: async (text: string) => {
				clipboard = text;
			},
		},
	});
	// Give the viewport a size so rows are drawn.
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
		new DOMRect(0, 0, 600, 400),
	);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function mount(
	data: CellValue[][],
	label = "sheet",
	onOperation: (operation: SheetOperation) => void = () => {},
) {
	let controller: SheetController | undefined;
	const view = render(() => (
		<Sheet
			ariaLabel={label}
			data={data}
			columns={columns}
			onOperation={onOperation}
			ref={(value) => {
				controller = value;
			}}
		/>
	));
	flush();
	const sheet = controller;
	const grid = view.container.querySelector<HTMLElement>("[role=grid]");
	if (!sheet || !grid) throw new Error("Sheet was not mounted");
	const cell = (row: number, col: number) => {
		const found = grid.querySelector<HTMLElement>(
			`[role=row][aria-rowindex="${row + 1}"] [role=gridcell][aria-colindex="${col + 1}"]`,
		);
		if (!found) throw new Error(`Cell ${row},${col} was not rendered`);
		return found;
	};
	return {
		sheet,
		grid,
		read: () => data.map((_, row) => columns.map((_, col) => sheet.getRawCellValue(row, col))),
		select: (row: number, col: number, endRow = row, endCol = col) => {
			sheet.setSelection([{ start: { row, col }, end: { row: endRow, col: endCol } }] as never);
			flush();
		},
		press: (key: string) => {
			fireEvent.keyDown(grid, { key, ctrlKey: true });
			flush();
		},
		paste: (text: string) => {
			const event = new Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
			grid.dispatchEvent(event);
			flush();
		},
		mouseDown: (row: number, col: number, init: MouseEventInit = {}) => {
			fireEvent.mouseDown(cell(row, col), { button: 0, ...init });
			flush();
		},
		cell,
	};
}

const ranges = (selection: Selection) =>
	selection.ranges.map(({ start, end }) => [start.row, start.col, end.row, end.col]);

describe("pasting text from a spreadsheet", () => {
	it("leaves the cell below alone", () => {
		const { paste, read, select } = mount([
			[null, null, null],
			["keep", "keep", "keep"],
		]);
		select(0, 0);
		paste("1\t2\r\n");
		expect(read()).toEqual([
			[1, 2, null],
			["keep", "keep", "keep"],
		]);
	});

	it("puts a multi-line cell into one cell", () => {
		const { paste, read, select } = mount([
			[null, null, null],
			["keep", "keep", "keep"],
		]);
		select(0, 0);
		paste('"two\nlines"\tnext\r\n');
		expect(read()).toEqual([
			["two\nlines", "next", null],
			["keep", "keep", "keep"],
		]);
	});
});

describe("copying formulas", () => {
	it("shifts relative references by the distance pasted", () => {
		const { paste, press, read, select } = mount([
			[1, "=A1*2", "=$A$1+A$1+$A1"],
			[2, null, null],
			[3, null, null],
		]);
		select(0, 1, 0, 2);
		press("c");
		select(2, 1);
		paste(clipboard);
		expect(read()[2]).toEqual([3, "=A3*2", "=$A$1+A$1+$A3"]);
	});

	it("shifts columns and survives line endings changed by the system clipboard", () => {
		const { paste, press, read, select } = mount([
			["=B1", null, null],
			["=B2", null, null],
		]);
		select(0, 0, 1, 0);
		press("c");
		select(0, 1);
		paste(clipboard.replaceAll("\n", "\r\n"));
		expect(read()).toEqual([
			["=B1", "=C1", null],
			["=B2", "=C2", null],
		]);
	});

	it("shifts formulas pasted into another sheet", () => {
		const from = mount([["=B1", null, null]], "from");
		const to = mount(
			[
				[null, null, null],
				[null, null, null],
			],
			"to",
		);
		from.select(0, 0);
		from.press("c");
		to.select(1, 1);
		to.paste(clipboard);
		expect(to.read()[1]).toEqual([null, "=C2", null]);
	});

	it("moves cut formulas unchanged", () => {
		const { paste, press, read, select } = mount([
			[1, "=A1*2", null],
			[2, null, null],
		]);
		select(0, 1);
		press("x");
		select(1, 1);
		paste(clipboard);
		expect(read()).toEqual([
			[1, null, null],
			[2, "=A1*2", null],
		]);
	});

	it("pastes formulas from elsewhere as they are", () => {
		const { paste, press, read, select } = mount([
			["=B1", null, null],
			[null, null, null],
		]);
		select(0, 0);
		press("c");
		select(1, 0);
		paste("=A1+1");
		expect(read()[1]?.[0]).toBe("=A1+1");
	});
});

describe("selecting several ranges", () => {
	const data: CellValue[][] = [
		[1, 2, 3],
		[4, 5, 6],
		[7, 8, 9],
	];

	it.each(["ctrlKey", "metaKey"])("adds the clicked cell with %s", (modifier) => {
		const { cell, mouseDown, sheet } = mount(data);
		mouseDown(0, 0);
		mouseDown(2, 2, { [modifier]: true });
		expect(ranges(sheet.getSelection())).toEqual([
			[0, 0, 0, 0],
			[2, 2, 2, 2],
		]);
		expect(sheet.getSelection().anchor).toEqual({ row: 2, col: 2 });
		expect(cell(0, 0).getAttribute("aria-selected")).toBe("true");
		expect(cell(2, 2).getAttribute("aria-selected")).toBe("true");
		mouseDown(1, 1);
		expect(ranges(sheet.getSelection())).toEqual([[1, 1, 1, 1]]);
	});

	it("extends only the newest range while dragging", async () => {
		const { mouseDown, sheet } = mount(data);
		mouseDown(0, 0);
		fireEvent.mouseUp(document);
		mouseDown(1, 0, { ctrlKey: true });
		fireEvent.mouseMove(document, { clientX: 250, clientY: 32 + 28 * 2 + 5, buttons: 1 });
		await new Promise((resolve) => requestAnimationFrame(resolve));
		flush();
		expect(ranges(sheet.getSelection())).toEqual([
			[0, 0, 0, 0],
			[1, 0, 2, 2],
		]);
	});

	it("clears every selected range once and restores it in one undo", () => {
		const { grid, mouseDown, read, sheet } = mount(data);
		mouseDown(0, 0);
		mouseDown(2, 2, { ctrlKey: true });
		fireEvent.keyDown(grid, { key: "Delete" });
		flush();
		expect(read()).toEqual([
			[null, 2, 3],
			[4, 5, 6],
			[7, 8, null],
		]);
		sheet.undo();
		expect(read()).toEqual(data);
	});

	it("clears a cell in overlapping ranges only once", () => {
		const cleared: number[] = [];
		const { grid, select, mouseDown } = mount(data, "sheet", (operation) => {
			if (operation.type === "batch-edit") cleared.push(operation.mutations.length);
		});
		select(0, 0, 1, 1);
		mouseDown(1, 1, { ctrlKey: true });
		fireEvent.keyDown(grid, { key: "Delete" });
		expect(cleared).toEqual([4]);
	});

	it("cuts only the cells that reach the clipboard", () => {
		const { mouseDown, press, read } = mount(data);
		mouseDown(0, 0);
		mouseDown(2, 2, { ctrlKey: true });
		press("x");
		const left = read().flat();
		for (const value of data.flat()) {
			expect(left.includes(value) || clipboard === String(value)).toBe(true);
		}
	});
});
