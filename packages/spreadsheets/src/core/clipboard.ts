import type { CellMutation, CellRange, CellValue, ColumnDef, PhysicalCellAddress } from "../types";
import { columnIdx, physicalRow, toNumber } from "./brands";
import { normalizeRange } from "./selection";

// ── TSV Serialization ────────────────────────────────────────────────────────

export function serializeToTSV(cells: CellValue[][], range: CellRange): string {
	const nr = normalizeRange(range);
	const rows: Array<Array<CellValue | undefined>> = [];

	for (let row = nr.start.row; row <= nr.end.row; row++) {
		const rowCells: Array<CellValue | undefined> = [];
		for (let col = nr.start.col; col <= nr.end.col; col++) {
			rowCells.push(cells[row]?.[col]);
		}
		rows.push(rowCells);
	}

	return formatTSV(rows);
}

/** Clipboard text for a block of cells, quoted the way spreadsheets do. */
export function formatTSV(rows: ReadonlyArray<ReadonlyArray<CellValue | undefined>>): string {
	return rows
		.map((row) => row.map((value) => quoteTSVCell(stringifyCellValue(value))).join("\t"))
		.join("\n");
}

/** Quote only what would otherwise be read back as several cells or as quoted. */
function quoteTSVCell(text: string): string {
	return /^"|[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * One cell and what ends it. A quoted cell may hold tabs and line breaks. Quotes
 * that do not wrap the whole cell are ordinary text.
 */
const TSV_CELL = /(?:"([^"]*(?:""[^"]*)*)"(?=[\t\r\n]|$)|([^\t\r\n]*))(\t|\r\n|\r|\n|$)/y;

export function parseTSV(text: string): CellValue[][] {
	if (!text.trim()) return [];

	const rows: CellValue[][] = [];
	let row: CellValue[] = [];
	TSV_CELL.lastIndex = 0;
	while (true) {
		const [, quoted, plain = "", end] = TSV_CELL.exec(text) ?? [];
		row.push(parseCellValue(quoted === undefined ? plain : quoted.replaceAll('""', '"')));
		if (end === "\t") continue;
		rows.push(row);
		row = [];
		// A final line break ends the last row; it does not start an empty one.
		if (!end || TSV_CELL.lastIndex >= text.length) return rows;
	}
}

// ── Paste Logic ──────────────────────────────────────────────────────────────

export function buildPasteMutations(
	parsed: CellValue[][],
	target: PhysicalCellAddress,
	currentCells: CellValue[][],
	columns: ColumnDef[],
): CellMutation[] {
	const mutations: CellMutation[] = [];

	for (let r = 0; r < parsed.length; r++) {
		const pasteRow = parsed[r];
		if (!pasteRow) continue;
		const targetRow = physicalRow(toNumber(target.row) + r);

		for (let c = 0; c < pasteRow.length; c++) {
			const targetCol = columnIdx(toNumber(target.col) + c);
			const colDef = columns[toNumber(targetCol)];
			if (!colDef) continue;
			if (colDef.editable === false) continue;

			const oldValue = currentCells[toNumber(targetRow)]?.[toNumber(targetCol)] ?? null;
			const newValue = pasteRow[c] ?? null;

			mutations.push({
				address: { row: targetRow, col: targetCol },
				columnId: colDef.id,
				oldValue,
				newValue,
				source: "paste",
			});
		}
	}

	return mutations;
}

// ── Value Helpers ────────────────────────────────────────────────────────────

function stringifyCellValue(value: CellValue | undefined): string {
	if (value === null || value === undefined) return "";
	return String(value);
}

function parseCellValue(text: string): CellValue {
	if (text === "") return null;

	const trimmed = text.trim();
	if (trimmed === "") return text;
	if (trimmed.startsWith("=")) {
		let rest = trimmed.slice(1);
		while (rest.startsWith("=")) {
			rest = rest.slice(1);
		}
		return `=${rest}`;
	}

	// Try number
	const num = Number(trimmed);
	if (!Number.isNaN(num)) return num;

	// Try boolean
	if (trimmed === "true") return true;
	if (trimmed === "false") return false;

	return text;
}
