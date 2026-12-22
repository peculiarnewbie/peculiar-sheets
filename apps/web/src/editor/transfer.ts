import { type LinkedCell, parseOps } from "@peculiarnewbie/sheet-core";
import { Result, type Result as ResultType, TaggedError } from "better-result";
import type { CellBlock, CopiedCells } from "./clipboard";

// What copied cells look like to other tabs. Any website can put data under this name
// on the clipboard, so it is checked like something from the network.

/** The name our own data has on the clipboard. */
export const COPIED_TYPE = "application/x-peculiar-sheets";

/** What the clipboard holds, in each of the forms we can read. Empty if absent. */
export interface PastedData {
	text: string;
	html: string;
	data: string;
}

export class UnreadableCopyError extends TaggedError("UnreadableCopyError")<{ message: string }> {}

export function writeCopied(copied: CopiedCells): string {
	const { id, contents, values, merges, links, rows, area } = copied;
	const { palette, grid } = copied.paint;
	const cells = { contents, values, paint: { palette, grid }, merges, links, rows, col: area.col };
	return `${id}\n${JSON.stringify(cells)}`;
}

/** Whether the clipboard still holds what was copied here. */
export function isFrom(copied: CopiedCells, { text, html, data }: PastedData): boolean {
	if (data) return data.startsWith(`${copied.id}\n`);
	// Clipboard managers bring back the table, but not our data.
	if (html) return html.includes(`data-copied="${copied.id}"`);
	return copied.text === text.replaceAll("\r\n", "\n");
}

const isPlace = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 1;

function isTable(value: unknown, height: number, width: number): value is string[][] {
	return (
		Array.isArray(value) &&
		value.length === height &&
		value.every(
			(row) =>
				Array.isArray(row) &&
				row.length === width &&
				row.every((text: unknown) => typeof text === "string"),
		)
	);
}

export function readCopied(
	data: string,
	valuesOnly: boolean,
): ResultType<CellBlock, UnreadableCopyError> {
	const refuse = (message: string) => Result.err(new UnreadableCopyError({ message }));
	return Result.try({
		try: (): unknown => JSON.parse(data.slice(data.indexOf("\n") + 1)),
		catch: () => new UnreadableCopyError({ message: "not JSON" }),
	}).andThen((raw): ResultType<CellBlock, UnreadableCopyError> => {
		if (typeof raw !== "object" || raw === null) return refuse("not an object");
		const read: Record<string, unknown> = { ...raw };
		const { contents, values, paint, merges, links, rows, col } = read;
		const height = Array.isArray(contents) ? contents.length : 0;
		const width = Array.isArray(contents) && Array.isArray(contents[0]) ? contents[0].length : 0;
		if (height === 0 || width === 0) return refuse("no cells");
		if (!isTable(contents, height, width) || !isTable(values, height, width)) {
			return refuse("cells are not a table of text");
		}
		if (valuesOnly) return Result.ok({ contents: values });
		if (!Array.isArray(rows) || rows.length !== height || !rows.every(isPlace) || !isPlace(col)) {
			return refuse("unknown origin");
		}
		if (!Array.isArray(merges)) return refuse("merged cells are not a list");
		if (!Array.isArray(links)) return refuse("links are not a list");
		const at = { sheet: 0, row: 1, col: 1 };
		const looks = typeof paint === "object" && paint !== null ? paint : {};
		const areas = merges.map((merge: unknown) => {
			const { row, col, ...size }: Record<string, unknown> =
				typeof merge === "object" && merge !== null ? { ...merge } : {};
			return { ...size, row: Number(row) + 1, col: Number(col) + 1 };
		});
		return parseOps([
			{ ...looks, ...at, t: "paint" },
			...areas.map((area) => ({ t: "merge", sheet: 0, area })),
			...links.map((link: unknown) => {
				const [row, col, target]: unknown[] = Array.isArray(link) ? link : [];
				return { t: "link", sheet: 0, cells: [[Number(row) + 1, Number(col) + 1, target]] };
			}),
		])
			.mapError(({ message }) => new UnreadableCopyError({ message }))
			.andThen((ops): ResultType<CellBlock, UnreadableCopyError> => {
				const checked: NonNullable<CellBlock["merges"]> = [];
				const linked: LinkedCell[] = [];
				let painted: CellBlock["paint"];
				for (const op of ops) {
					if (op.t === "paint") painted = { palette: op.palette, grid: op.grid };
					for (const [row, col, link] of op.t === "link" ? op.cells : []) {
						if (link && row <= height && col <= width) linked.push([row - 1, col - 1, link]);
					}
					if (op.t !== "merge") continue;
					const { row, col, rows, cols } = op.area;
					if (row + rows - 1 > height || col + cols - 1 > width) return refuse("merged too far");
					checked.push({ ...op.area, row: row - 1, col: col - 1 });
				}
				if (painted?.grid.length !== height || painted.grid[0]?.length !== width) {
					return refuse("formatting of another size");
				}
				const origin = { rows, col };
				const known = { paint: painted, merges: checked, links: linked, isOwn: true };
				return Result.ok({ contents, ...known, origin });
			});
	});
}
