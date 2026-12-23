import {
	type Area,
	type CellStyle,
	type CellValue,
	safeTarget,
	toRelative,
	type Workbook,
	wouldChange,
} from "@peculiarnewbie/sheet-core";
import { safeColor } from "./boxes";
import type { CopiedCells } from "./clipboard";
import { coveredCells } from "./geometry";

// Copied cells as other apps get them: a table with formatting. Google Sheets reads the
// `data-sheets-*` attributes it writes itself, but only behind its own marker, which
// LibreOffice's web version uses for the same reason. Excel reads `mso-number-format`.

/** Text size in new spreadsheets here. Leaving it out gives other apps' usual size. */
const USUAL_SIZE = 12;

const escape = (text: string) =>
	text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
const attribute = (name: string, value: string) => ` ${name}="${escape(value)}"`;
const json = (name: string, value: Record<number, string | number>) =>
	attribute(name, JSON.stringify(value));

/** A number format as a CSS string, the way Office writes it. */
const officeFormat = (format: string) =>
	`mso-number-format:"${format.replace(/[^a-z0-9 ]/gi, (char) => (char === '"' ? "\\0022" : `\\${char}`))}"`;

function styleCss(book: Workbook, { fill, font, border, alignment, num_fmt }: CellStyle): string[] {
	const color = (value: CellStyle["fill"]["color"]) => safeColor(book.color(value));
	const background = color(fill.color);
	const ink = color(font.color);
	const size = Number(font.sz) || USUAL_SIZE;
	const lines = `${font.u ? "underline " : ""}${font.strike ? "line-through" : ""}`.trim();
	const { vertical, wrap_text } = alignment ?? {};
	const edges = (["top", "right", "bottom", "left"] as const).map((side) => {
		const edge = border[side];
		return edge && `border-${side}:1px solid ${color(edge.color) ?? "#000000"}`;
	});
	return [
		background && `background-color:${background}`,
		ink && `color:${ink}`,
		font.b && "font-weight:bold",
		font.i && "font-style:italic",
		lines && `text-decoration:${lines}`,
		size !== USUAL_SIZE && `font-size:${size}pt`,
		vertical === "top" && "vertical-align:top",
		vertical === "center" && "vertical-align:middle",
		wrap_text && "white-space:normal",
		...edges,
		num_fmt.toLowerCase() !== "general" && officeFormat(num_fmt),
	].filter((rule): rule is string => Boolean(rule));
}

function alignment(style: CellStyle, kind: CellValue["kind"]): string | undefined {
	const chosen = style.alignment?.horizontal ?? "general";
	if (chosen === "left" || chosen === "center" || chosen === "right") return chosen;
	if (kind === "number" || kind === "date") return "right";
	return kind === "boolean" || kind === "error" ? "center" : undefined;
}

/** The value as Google Sheets writes it. */
function valueData(value: CellValue): string {
	switch (value.kind) {
		case "number":
		case "date":
			return json("data-sheets-value", { 1: 3, 3: value.number });
		case "boolean":
			return json("data-sheets-value", { 1: 4, 4: value.text === "TRUE" ? 1 : 0 });
		case "text":
			return json("data-sheets-value", {
				1: 2,
				2: value.text,
				...(wouldChange(value.text) ? { 6: 1 } : {}),
			});
		default:
			return "";
	}
}

/**
 * The copied cells as a table with formatting, read while the spreadsheet still is as it
 * was. Undefined if there are too many of them: other apps then get their text only.
 */
export function writeHtml(copied: CopiedCells, book: Workbook): string | undefined {
	const { id, sheet, area, rows, contents, results, shown, paint, merges, links } = copied;
	if (!results) return undefined;
	const block: Area = { row: 0, col: 0, rows: rows.length, cols: area.cols };
	const isCovered = coveredCells(block, merges);
	const spans = new Map(
		merges.map(({ row, col, rows, cols }) => [
			`${row},${col}`,
			`${rows > 1 ? ` rowspan="${rows}"` : ""}${cols > 1 ? ` colspan="${cols}"` : ""}`,
		]),
	);
	const targets = new Map(links.map(([row, col, link]) => [`${row},${col}`, safeTarget(link)]));
	/** Formulas can only come along if the rows between them do as well. */
	const isWhole = rows.length === area.rows;

	const looks = paint.palette.map((style) => {
		const format = style.num_fmt.toLowerCase() === "general" ? undefined : style.num_fmt;
		const css = styleCss(book, style);
		return {
			style,
			css,
			format: format && json("data-sheets-numberformat", { 1: 2, 2: format, 3: 1 }),
		};
	});
	const styles = new Map<string, string>();
	/** The style attribute of a cell. There are few different ones. */
	const styleOf = (entry: number, value: CellValue): string => {
		const isMarked = value.kind === "text" && wouldChange(value.text);
		const key = `${entry} ${value.kind} ${isMarked}`;
		const known = styles.get(key);
		if (known !== undefined) return known;
		const look = looks[entry];
		const aligned = look && alignment(look.style, value.kind);
		const css = [
			...(look?.css ?? []),
			...(aligned ? [`text-align:${aligned}`] : []),
			...(isMarked ? [officeFormat("@")] : []),
		];
		const written = css.length > 0 ? attribute("style", css.join(";")) : "";
		styles.set(key, written);
		return written;
	};

	const lines = rows.map((row, r) => {
		const cells = Array.from({ length: area.cols }, (_, c) => {
			if (isCovered({ row: r, col: c })) return "";
			const value: CellValue = results[r]?.[c] ?? { kind: "empty" };
			const entry = paint.grid[r]?.[c] ?? 0;
			let data = valueData(value);
			if (data) {
				data += looks[entry]?.format ?? "";
				const content = contents[r]?.[c] ?? "";
				if (isWhole && content.startsWith("=")) {
					const formula = toRelative(content, { row, col: area.col + c }, area);
					if (formula !== undefined) data += attribute("data-sheets-formula", formula);
				}
			}
			let text = escape(shown[r]?.[c] ?? "").replaceAll("\n", "<br>");
			const target = targets.get(`${r},${c}`);
			if (target) {
				data += attribute("data-sheets-hyperlink", target);
				text = `<a class="in-cell-link" target="_blank"${attribute("href", target)}>${text}</a>`;
			}
			return `<td${styleOf(entry, value)}${spans.get(`${r},${c}`) ?? ""}${data}>${text}</td>`;
		});
		return `<tr>${cells.join("")}</tr>`;
	});
	const columns = Array.from(
		{ length: area.cols },
		(_, c) => `<col width="${Math.round(book.size(sheet, "col", area.col + c))}">`,
	);
	return [
		"<google-sheets-html-origin></google-sheets-html-origin>",
		"<style>br{mso-data-placement:same-cell}</style>",
		`<table data-sheets-root="1" data-copied="${id}" cellspacing="0" cellpadding="2"`,
		' style="border-collapse:collapse;font-family:Arial;font-size:10pt">',
		`<colgroup>${columns.join("")}</colgroup><tbody>${lines.join("")}</tbody></table>`,
	].join("");
}
