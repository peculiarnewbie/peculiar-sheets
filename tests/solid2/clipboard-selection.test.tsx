import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "../../packages/spreadsheets/src/Sheet";
import type { CellValue, ColumnDef, SheetController } from "../../packages/spreadsheets/src/types";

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
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function mount(data: CellValue[][], label = "sheet") {
	let controller: SheetController | undefined;
	const view = render(() => (
		<Sheet
			ariaLabel={label}
			data={data}
			columns={columns}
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
