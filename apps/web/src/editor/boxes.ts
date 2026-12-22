import type { Area, SheetId, Workbook } from "@peculiarnewbie/sheet-core";
import { type AxisLayout, areaRect } from "./geometry";

/** One painted cell. Blank cells without formatting produce no box at all. */
export interface CellBox {
	key: number;
	text: string;
	css: string;
	class: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const OVERFLOW_COLUMNS = 12;

export interface BoxContext {
	book: Workbook;
	sheet: SheetId;
	rows: AxisLayout;
	cols: AxisLayout;
	merges: readonly Area[];
}

export function cellBox(context: BoxContext, row: number, col: number): CellBox | undefined {
	const { book, sheet, rows, cols } = context;
	const merge = context.merges.find(
		(area) =>
			row >= area.row &&
			row < area.row + area.rows &&
			col >= area.col &&
			col < area.col + area.cols,
	);
	if (merge && (merge.row !== row || merge.col !== col)) return undefined;
	const { text, kind, style: extended } = book.cell(sheet, row, col);
	const { fill, font, border, alignment } = extended.style;
	const background = safeColor(book.color(fill.color));
	const edges = [border.top, border.right, border.bottom, border.left];
	if (!text && !background && !merge && edges.every((edge) => !edge)) return undefined;

	const rect = areaRect(merge ?? { row, col, rows: 1, cols: 1 }, rows, cols);
	if (rect.width === 0 || rect.height === 0) return undefined; // Hidden
	const wrap = alignment?.wrap_text === true;
	const chosen = alignment?.horizontal ?? "general";
	const horizontal =
		chosen === "general"
			? kind === "number"
				? "right"
				: kind === "boolean" || kind === "error"
					? "center"
					: "left"
			: chosen;
	let width = rect.width;
	// Long text runs on over blank neighbours, as people expect from a spreadsheet.
	if (kind === "text" && !wrap && !merge && horizontal === "left" && text.length * 5 > width) {
		for (let next = col + 1; next <= Math.min(cols.count, col + OVERFLOW_COLUMNS); next++) {
			if (book.displayText(sheet, row, next) !== "") break;
			if (
				context.merges.some(
					(area) => area.row <= row && row < area.row + area.rows && area.col === next,
				)
			) {
				break;
			}
			width += cols.end(next) - cols.start(next);
		}
	}
	const color = safeColor(book.color(font.color));
	const decoration = `${font.u ? "underline " : ""}${font.strike ? "line-through" : ""}`.trim();
	const css = [
		`left:${rect.left}px;top:${rect.top}px;width:${width}px;height:${rect.height}px`,
		`font-size:${Number(font.sz) || 12}px`,
		(background || merge) && `--fill:${background ?? "#ffffff"}`,
		width > rect.width && `--own:${rect.width}px`,
		color && `color:${color}`,
		font.b && "font-weight:700",
		font.i && "font-style:italic",
		decoration && `text-decoration:${decoration}`,
		edgeShadow(edges.map((edge) => edge && (safeColor(book.color(edge.color)) ?? "#000000"))),
	];
	const chosenVertical = alignment?.vertical;
	const vertical =
		chosenVertical === "top" ? "top" : chosenVertical === "center" ? "middle" : "bottom";
	return {
		key: row * 20_000 + col,
		text,
		css: css.filter(Boolean).join(";"),
		class: `cell ${horizontal === "center" || horizontal === "right" ? horizontal : "left"} ${vertical}${wrap ? " wrap" : ""}${kind === "error" ? " error" : ""}`,
	};
}

/** Colours come from other people's documents and end up in a style attribute. */
export function safeColor(value: string | undefined): string | undefined {
	return value && HEX.test(value) ? value : undefined;
}

function edgeShadow(edges: (string | undefined)[]): string {
	const [top, right, bottom, left] = edges;
	const shadows = [
		top && `inset 0 1px ${top}`,
		right && `inset -1px 0 ${right}`,
		bottom && `inset 0 -1px ${bottom}`,
		left && `inset 1px 0 ${left}`,
	].filter(Boolean);
	return shadows.length > 0 ? `box-shadow:${shadows.join(",")}` : "";
}
