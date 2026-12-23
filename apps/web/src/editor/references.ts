import {
	type Area,
	type DefinedName,
	formulaNames,
	formulaReferences,
	type SheetId,
	type SheetInfo,
} from "@peculiarnewbie/sheet-core";
import { findName, namedPlace } from "./names";

// The cells a formula uses are outlined in the grid, each in the colour its
// name has in the text.

/** Dark enough to read as text, and neighbours differ for colour-blind people too. */
const COLORS = ["#c2410c", "#7c2fd6", "#357a00", "#c0157a", "#0b6fb8", "#8a5a00"] as const;

export interface Place {
	sheet: SheetId;
	area: Area;
	color: string;
}
export interface ColoredReference {
	/** The part of the formula's text it takes up. */
	start: number;
	end: number;
	/** References to the same cells share one place. */
	place: Place;
}
export interface TextPart {
	text: string;
	color?: string;
	/** The reference the caret is at. */
	isCurrent?: boolean;
}

/** `home` is the sheet the formula is on, which references without a sheet's name mean. */
export function colorReferences(
	formula: string,
	home: SheetId,
	sheets: readonly SheetInfo[],
	names: readonly DefinedName[] = [],
): ColoredReference[] {
	const places = new Map<string, Place>();
	const direct = formulaReferences(formula).flatMap(({ start, end, sheet: name, area }) => {
		const sheet =
			name === undefined
				? home
				: sheets.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.id;
		return sheet === undefined ? [] : [{ start, end, sheet, area }];
	});
	const named =
		names.length === 0
			? []
			: formulaNames(formula).flatMap(({ name, start, end }) => {
					const known = findName(names, name, home);
					const place = known && namedPlace(known, sheets);
					return place ? [{ start, end, ...place }] : [];
				});
	const found = [...direct, ...named].sort((a, b) => a.start - b.start);
	return found.map(({ start, end, sheet, area }) => {
		const key = [sheet, area.row, area.col, area.rows, area.cols].join();
		const color = COLORS[places.size % COLORS.length] ?? COLORS[0];
		const place = places.get(key) ?? { sheet, area, color };
		places.set(key, place);
		return { start, end, place };
	});
}

export function referenceAt(
	references: readonly ColoredReference[],
	caret: number,
): ColoredReference | undefined {
	return references.find(({ start, end }) => start <= caret && caret <= end);
}

export function colorText(
	text: string,
	references: readonly ColoredReference[],
	current?: ColoredReference,
): TextPart[] {
	const parts: TextPart[] = [];
	let done = 0;
	for (const reference of references) {
		const { start, end, place } = reference;
		parts.push({ text: text.slice(done, start) });
		parts.push({
			text: text.slice(start, end),
			color: place.color,
			isCurrent: reference === current,
		});
		done = end;
	}
	parts.push({ text: text.slice(done) });
	return parts.filter((part) => part.text !== "");
}
