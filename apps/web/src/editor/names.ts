import {
	type Area,
	areaName,
	axisLimit,
	columnName,
	type DefinedName,
	formulaReferences,
	type SheetId,
	type SheetInfo,
	sheetPrefix,
} from "@peculiarnewbie/sheet-core";

// Named ranges: what they stand for, and how to write that.

/** A block of cells on one of the sheets. */
export interface SheetArea {
	sheet: SheetId;
	area: Area;
}

/** Excel keeps print areas and the like as names that nobody is meant to see. */
export const isForPeople = ({ name }: DefinedName) => !name.toLowerCase().startsWith("_xlnm.");

/** The name that a formula on this sheet means. One of the sheet's own comes first. */
export function findName(
	names: readonly DefinedName[],
	wanted: string,
	home: SheetId,
): DefinedName | undefined {
	const same = names.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
	return same.find(({ scope }) => scope === home) ?? same.find(({ scope }) => scope === undefined);
}

/** The cells this text stands for, if it is one reference and nothing else. */
export function readPlace(
	text: string,
	home: SheetId | undefined,
	sheets: readonly SheetInfo[],
): SheetArea | undefined {
	const [found] = formulaReferences(`=${text}`);
	if (!found || found.start !== 1 || found.end !== text.length + 1) return undefined;
	const name = found.sheet?.toLowerCase();
	const sheet =
		name === undefined ? home : sheets.find((entry) => entry.name.toLowerCase() === name)?.id;
	return sheet === undefined ? undefined : { sheet, area: found.area };
}

/** The cells a name stands for. Undefined if it is a value or a calculation. */
export function namedPlace(
	{ formula, scope }: DefinedName,
	sheets: readonly SheetInfo[],
): SheetArea | undefined {
	return readPlace(formula, scope, sheets);
}

/** These cells as people write them, such as "B2:C9", or "B:C" for whole columns. */
export function shortName(area: Area): string {
	const { row, col, rows, cols } = area;
	if (rows === axisLimit("row")) return `${columnName(col)}:${columnName(col + cols - 1)}`;
	return cols === axisLimit("col") ? `${row}:${row + rows - 1}` : areaName(area);
}

/** What a name for these cells has to say, so that it means the same everywhere. */
export function fixedReference(sheetName: string, area: Area): string {
	return sheetPrefix(sheetName) + shortName(area).replace(/[A-Z]+|\d+/g, (part) => `$${part}`);
}
