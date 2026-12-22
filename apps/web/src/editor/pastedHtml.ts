import {
	type Area,
	type CellStyle,
	fromRelative,
	type LinkedCell,
	type Locale,
	readLocal,
	safeTarget,
} from "@peculiarnewbie/sheet-core";
import { Result } from "better-result";
import { type CellBlock, MAX_COPY_CELLS } from "./clipboard";
import { asText, officeFormat, readShown, settleFormulas, usableFormats } from "./foreign";

// Reads tables copied from other apps: spreadsheets, documents, web pages. The page is
// only parsed, never shown, so nothing in it runs or gets loaded, and what is taken from
// it is text, switches, sizes and colours in our own notation.

type Edge = NonNullable<CellStyle["border"]["top"]>;
const EDGES = ["top", "right", "bottom", "left"] as const;

/** What one element says about how its cell looks. */
interface Look {
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strike?: boolean;
	color?: string;
	/** In points. */
	size?: number;
	fill?: string;
	horizontal?: "left" | "center" | "right";
	vertical?: "top" | "center" | "bottom";
	wrap?: boolean;
	format?: string;
	edges?: Partial<Record<(typeof EDGES)[number], Edge | null>>;
}

/** Browsers drop CSS they don't know, unless it looks like a variable. */
const FORMAT_PROPERTY = "--mso-number-format";
const LINE_BREAKING = new Set(["P", "DIV", "LI", "TR", "UL", "OL", "H1", "H2", "H3", "H4", "PRE"]);
const UNSEEN = new Set(["STYLE", "SCRIPT", "TEMPLATE", "TITLE", "NOSCRIPT"]);
const GOOGLE_SIZE = 10;

const isElement = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE;

/** Values that refer to another element's colour, which there is none to ask for. */
const NO_COLOR = /^(?:inherit|initial|revert|revert-layer|unset|currentcolor)$/i;

/** Turns any CSS colour into `#rrggbb`, as seen on white paper. */
function createColorReader(): (css: string) => string | undefined {
	const known = new Map<string, string | undefined>();
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const pen = canvas.getContext("2d", { willReadFrequently: true });
	return (css) => {
		if (!known.has(css)) {
			const isColor = pen && CSS.supports("color", css) && !NO_COLOR.test(css);
			if (isColor) {
				pen.fillStyle = "#ffffff";
				pen.fillRect(0, 0, 1, 1);
				pen.fillStyle = css;
				pen.fillRect(0, 0, 1, 1);
				const [red = 0, green = 0, blue = 0] = pen.getImageData(0, 0, 1, 1).data;
				const hex = [red, green, blue].map((part) => part.toString(16).padStart(2, "0"));
				known.set(css, `#${hex.join("")}`);
			} else known.set(css, undefined);
		}
		return known.get(css);
	};
}

/** From 0 for black to 1 for white, as bright as people see it. */
function brightness(hex: string): number {
	const part = (from: number) => Number.parseInt(hex.slice(from, from + 2), 16) / 255;
	return 0.3 * part(1) + 0.59 * part(3) + 0.11 * part(5);
}

function pointsOf(css: string): number | undefined {
	const [, amount, unit] = /^([\d.]+)(px|pt)$/.exec(css) ?? [];
	return amount === undefined ? undefined : Number(amount) * (unit === "px" ? 0.75 : 1);
}

function edgeOf(style: string, width: string, color: string | undefined): Edge | null {
	if (style === "none" || style === "hidden" || width === "0px") return null;
	const points = pointsOf(width) ?? { thin: 0.75, medium: 2, thick: 3 }[width] ?? 0.75;
	const solid = points >= 2 ? "thick" : points >= 1.1 ? "medium" : "thin";
	const names: Record<string, string> = {
		double: "double",
		dotted: "dotted",
		dashed: "mediumdashed",
	};
	return { style: (names[style] ?? solid) as Edge["style"], color: color ?? "#000000" };
}

/** Reads what elements say about looks, with the rules of the page's style sheets. */
function createLookReader(page: Document, usesSheets: boolean): (element: HTMLElement) => Look {
	const toHex = createColorReader();
	const rules = new Map<string, CSSStyleDeclaration[]>();
	for (const { textContent } of usesSheets ? page.querySelectorAll("style") : []) {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(textContent ?? "");
		for (const rule of sheet.cssRules) {
			if (!(rule instanceof CSSStyleRule)) continue;
			for (const selector of rule.selectorText.split(",")) {
				const key = selector.trim().toLowerCase();
				rules.set(key, [...(rules.get(key) ?? []), rule.style]);
			}
		}
	}

	function read(element: HTMLElement): Look {
		const tag = element.tagName;
		const own = [
			...(rules.get(tag.toLowerCase()) ?? []),
			...[...element.classList].flatMap((name) => rules.get(`.${name.toLowerCase()}`) ?? []),
			element.style,
		].reverse();
		const css = (name: string): string => {
			for (const declared of own) {
				const value = declared.getPropertyValue(name).trim();
				if (value !== "") return value;
			}
			return "";
		};
		const attribute = (name: string) => element.getAttribute(name) ?? "";
		const look: Look = {};
		if (tag === "TH" || tag === "B" || tag === "STRONG") look.bold = true;
		if (tag === "TH") look.horizontal = "center";
		if (tag === "I" || tag === "EM") look.italic = true;
		if (tag === "U" || tag === "INS") look.underline = true;
		if (tag === "S" || tag === "STRIKE" || tag === "DEL") look.strike = true;

		const weight = css("font-weight");
		if (weight) look.bold = weight.startsWith("bold") || Number(weight) >= 600;
		const slant = css("font-style");
		if (slant) look.italic = slant !== "normal";
		const lines = css("text-decoration-line") || css("text-decoration");
		if (lines) {
			look.underline = lines.includes("underline");
			look.strike = lines.includes("line-through");
		}
		const color = toHex(css("color") || attribute("color"));
		if (color) look.color = color;
		const size = pointsOf(css("font-size"));
		if (size) look.size = size;
		const fill = toHex(css("background-color") || attribute("bgcolor"));
		if (fill) look.fill = fill;
		const across = (css("text-align") || attribute("align")).replace("-webkit-", "").toLowerCase();
		if (across === "left" || across === "center" || across === "right") look.horizontal = across;
		const upright = (css("vertical-align") || attribute("valign")).toLowerCase();
		if (upright === "top" || upright === "bottom") look.vertical = upright;
		if (upright === "middle") look.vertical = "center";
		const space = css("white-space");
		if (space) look.wrap = !space.includes("nowrap") && space !== "pre";
		const format = css(FORMAT_PROPERTY);
		if (format) {
			const read = officeFormat(format);
			if (read) look.format = read;
		}
		for (const side of EDGES) {
			const style = css(`border-${side}-style`);
			if (!style) continue;
			const edge = edgeOf(style, css(`border-${side}-width`), toHex(css(`border-${side}-color`)));
			look.edges = { ...look.edges, [side]: edge };
		}
		return look;
	}

	// Most cells of a table are described in the same words.
	const known = new Map<string, Look>();
	return (element) => {
		const { tagName, className } = element;
		const attributes = ["style", "align", "valign", "bgcolor", "color"];
		const key = [tagName, className, ...attributes.map((name) => element.getAttribute(name))].join(
			"\n",
		);
		const look = known.get(key) ?? read(element);
		known.set(key, look);
		return look;
	};
}

/** What passes on from a table or row to the text in its cells. */
const inherited = ({ bold, italic, color, size, horizontal, wrap, fill }: Look): Look =>
	withoutGaps({ bold, italic, color, size, horizontal, wrap, fill });
/** What an element around all of a cell's text says about it. */
const ofText = ({ bold, italic, underline, strike, color, size }: Look): Look =>
	withoutGaps({ bold, italic, underline, strike, color, size });
function withoutGaps(look: { [Name in keyof Look]: Look[Name] | undefined }): Look {
	return Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined));
}

/** The look of elements that hold all of the cell's text, such as `<td><b>…</b></td>`. */
function lookInside(cell: HTMLElement, read: (element: HTMLElement) => Look): Look {
	let look: Look = {};
	for (let element = cell; element.childElementCount > 0; ) {
		const inside = [...element.childNodes].filter((node) => shownText([node]) !== "");
		const [only] = inside;
		if (inside.length !== 1 || !only || !isElement(only)) return look;
		element = only;
		look = { ...look, ...ofText(read(element)) };
	}
	return look;
}

/** Whether there is text besides the rows of a table, which would be lost without it. */
function hasOtherText(node: Node, table: HTMLTableElement): boolean {
	if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").trim() !== "";
	if (!isElement(node) || UNSEEN.has(node.tagName)) return false;
	if (node.tagName === "TR" && node.closest("table") === table) return false;
	return [...node.childNodes].some((child) => hasOtherText(child, table));
}

/** The text of these nodes, as a page would show it. */
function shownText(nodes: Iterable<Node>): string {
	let text = "";
	const visit = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE)
			text += (node.nodeValue ?? "").replace(/[ \t\r\n\f]+/g, " ");
		if (!isElement(node) || UNSEEN.has(node.tagName)) return;
		if (node.tagName === "BR") text += "\n";
		const breaks = LINE_BREAKING.has(node.tagName);
		if (breaks && /[^\n]$/.test(text)) text += "\n";
		for (const child of node.childNodes) visit(child);
		if (breaks && /[^\n]$/.test(text)) text += "\n";
	};
	for (const node of nodes) visit(node);
	return (
		text
			.replace(/ {2,}/g, " ")
			.replace(/ ?\n ?/g, "\n")
			.replaceAll("\u00a0", " ")
			// Excel puts a space that doesn't break into every blank cell.
			.trim()
	);
}

/** An object written as JSON. Another app wrote it, so anything can be in there. */
function parseJson(text: string | null): Record<string, unknown> | undefined {
	const value = text ? Result.try((): unknown => JSON.parse(text)).unwrapOr(undefined) : undefined;
	return typeof value === "object" && value !== null ? { ...value } : undefined;
}

interface Content {
	/** What to type. */
	text: string;
	/** The same, going by what the cell shows. */
	shown: string;
	/** A formula written relative to its cell. */
	formula?: string;
	format?: string;
	isText: boolean;
}

/** Where a cell links to, if all of its text does. */
function linkOf(cell: HTMLElement): string | undefined {
	const given = cell.getAttribute("data-sheets-hyperlink");
	const [link, ...others] = cell.querySelectorAll("a[href]");
	const isWhole = link && others.length === 0 && shownText([link]) === shownText(cell.childNodes);
	const target = given ?? (isWhole ? link.getAttribute("href") : undefined);
	return target ? safeTarget({ type: "External", target }) : undefined;
}

/** The value of a cell, as exactly as the app gives it. */
function contentOf(cell: HTMLElement, look: Look, isSpreadsheet: boolean, locale: Locale): Content {
	const seen = shownText(cell.childNodes);
	// In a spreadsheet, what shows as a formula is text.
	const local = readLocal(isSpreadsheet && seen.startsWith("=") ? asText(seen) : seen, locale);
	const shown = local.format === undefined ? local.text : asText(seen);
	const relative = cell.getAttribute("data-sheets-formula");
	const formula = relative?.startsWith("=") ? { formula: relative } : {};
	// LibreOffice: the value, and after two numbers for languages its format. It also writes
	// what Google Sheets does, but leaves out the decimals.
	const number = cell.getAttribute("sdval");
	if (number && Number.isFinite(Number(number))) {
		const [, , ...rest] = (cell.getAttribute("sdnum") ?? "").split(";");
		const format = rest.join(";");
		return { text: number, shown, isText: false, ...formula, ...(format ? { format } : {}) };
	}
	const google = parseJson(cell.getAttribute("data-sheets-value"));
	if (google) {
		const pattern = parseJson(cell.getAttribute("data-sheets-numberformat"))?.[2];
		const more = { shown, ...formula, ...(typeof pattern === "string" ? { format: pattern } : {}) };
		if (google[1] === 2 && typeof google[2] === "string") {
			const text = asText(google[2]);
			return { ...more, text, shown: text, isText: true };
		}
		if (google[1] === 3 && typeof google[3] === "number") {
			return { ...more, text: String(google[3]), isText: false };
		}
		if (google[1] === 4) return { ...more, text: google[4] ? "TRUE" : "FALSE", isText: false };
		return { ...more, text: shown, isText: false };
	}
	const text = look.format === undefined ? local.text : readShown(seen, look.format, locale);
	const isText = asText(text) === text;
	// What Office calls its short date is written differently everywhere.
	const isShort = look.format === "m/d/yyyy" && local.format !== undefined;
	const format = isShort ? local.format : (look.format ?? local.format);
	return { text, shown, isText, ...(format === undefined ? {} : { format }) };
}

interface PlacedCell {
	element: HTMLElement;
	area: Area;
	/** Looks passed on by the table and the row. */
	around: Look;
}

/** Puts every cell of a table in its place, minding cells that span others. */
function placeCells(table: HTMLTableElement, read: (element: HTMLElement) => Look) {
	const placed: PlacedCell[] = [];
	const taken = new Set<string>();
	const around = inherited(read(table));
	const lines = [...table.rows].filter((row) => row.style.display !== "none");
	let width = 0;
	for (const [row, line] of lines.entries()) {
		const look = { ...around, ...inherited(read(line)) };
		let col = 0;
		for (const element of line.cells) {
			while (taken.has(`${row},${col}`)) col += 1;
			// Excel marks text that runs over blank neighbours like this.
			const isLong = /mso-ignore:\s*colspan/i.test(element.getAttribute("style") ?? "");
			const cols = element.colSpan;
			const rows = Math.min(element.rowSpan || lines.length, lines.length - row);
			if ((width = Math.max(width, col + cols)) * lines.length > MAX_COPY_CELLS) return undefined;
			for (let r = row; r < row + rows; r++) {
				for (let c = col; c < col + cols; c++) taken.add(`${r},${c}`);
			}
			placed.push({ element, area: { row, col, rows, cols: isLong ? 1 : cols }, around: look });
			col += cols;
		}
	}
	return { placed, height: lines.length, width };
}

/** The style of a cell that looks like this, starting from one nobody formatted. */
function styleOf(look: Look, plain: CellStyle, usualSize: number): CellStyle {
	const fill = look.fill === "#ffffff" ? undefined : look.fill;
	const isUsual = !look.color || look.color === "#000000";
	const size = look.size === undefined ? 0 : Math.round(look.size);
	const isSized = size >= 6 && size !== Math.round(usualSize);
	const border = Object.fromEntries(
		EDGES.flatMap((side) => {
			const edge = look.edges?.[side];
			return edge ? [[side, edge]] : [];
		}),
	);
	const alignment = {
		horizontal: look.horizontal ?? "general",
		vertical: look.vertical ?? "bottom",
		wrap_text: look.wrap ?? false,
	} as const;
	const isAligned = Boolean(
		look.horizontal || alignment.vertical !== "bottom" || alignment.wrap_text,
	);
	const { alignment: _, ...base } = plain;
	return {
		...base,
		num_fmt: look.format ?? "general",
		fill: fill ? { color: fill } : {},
		font: {
			...plain.font,
			b: look.bold ?? false,
			i: look.italic ?? false,
			u: look.underline ?? false,
			strike: look.strike ?? false,
			...(isUsual ? {} : { color: look.color }),
			...(isSized ? { sz: Math.min(size, 96) } : {}),
		},
		border,
		...(isAligned ? { alignment } : {}),
	};
}

/** The size most of the text has. */
function commonSize(looks: readonly Look[]): number {
	const counts = new Map<number, number>();
	for (const { size } of looks) if (size) counts.set(size, (counts.get(size) ?? 0) + 1);
	return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? 0;
}

/**
 * The table on the clipboard, if that is all there is on it. `plain` is the style of a cell
 * that nobody formatted. Numbers and dates are read the way this locale writes them.
 */
export function readHtml(html: string, plain: CellStyle, locale: Locale): CellBlock | undefined {
	const source = html.replace(/(?<![\w-])mso-number-format\s*:/gi, `${FORMAT_PROPERTY}:`);
	const page = new DOMParser().parseFromString(source, "text/html");
	const isGoogle = page.querySelector("google-sheets-html-origin, [data-sheets-root]") !== null;
	const maker = [...page.querySelectorAll("meta[name]")]
		.map((meta) => meta.getAttribute("content") ?? "")
		.join(" ");
	const isSpreadsheet = isGoogle || /excel|libreoffice|openoffice|wps/i.test(maker);
	// Google Sheets' style sheet draws grid lines, which are not borders of the cells.
	const read = createLookReader(page, !isGoogle);

	const tables = page.querySelectorAll("table:not(table table)");
	const [table] = tables;
	let cells: ReturnType<typeof placeCells>;
	if (table instanceof HTMLTableElement && tables.length === 1) {
		cells = placeCells(table, read);
		if (hasOtherText(page.body, table)) return undefined;
	} else {
		// Google Sheets hands out a single cell without a table.
		const alone = page.querySelector<HTMLElement>("[data-sheets-root][data-sheets-value]");
		if (!alone || tables.length > 0) return undefined;
		const area = { row: 0, col: 0, rows: 1, cols: 1 };
		cells = { placed: [{ element: alone, area, around: {} }], height: 1, width: 1 };
	}
	if (!cells || cells.placed.length === 0) return undefined;
	const { placed, height, width } = cells;

	const found = placed.map(({ element, area, around }) => {
		const look = { ...around, ...read(element), ...lookInside(element, read) };
		return { area, look, content: contentOf(element, look, isSpreadsheet, locale) };
	});
	const formats = usableFormats(found.flatMap(({ content }) => content.format ?? []));
	const usualSize = isGoogle
		? GOOGLE_SIZE
		: (read(page.createElement("td")).size ?? commonSize(found.map(({ look }) => look)));

	const block = { row: 1, col: 1, rows: height, cols: width };
	const contents = Array.from({ length: height }, () => Array.from({ length: width }, () => ""));
	const results = contents.map((row) => [...row]);
	const palette: CellStyle[] = [styleOf({}, plain, usualSize)];
	const grid = contents.map((row) => row.map(() => 0));
	const entries = new Map<string, number>();
	const merges: Area[] = [];
	const links = placed.flatMap(({ element, area }): LinkedCell[] => {
		const target = linkOf(element);
		return target ? [[area.row, area.col, { type: "External", target }]] : [];
	});
	let hasFormulas = false;
	for (const { area, content, look } of found) {
		const isUsable = content.format !== undefined && formats.has(content.format);
		// Without its format, the number of a date would say nothing.
		const text = content.format === undefined || isUsable ? content.text : content.shown;
		const at = { row: area.row + 1, col: area.col + 1 };
		const formula = content.formula && fromRelative(content.formula, at, block);
		if (formula) hasFormulas = true;
		const line = contents[area.row];
		const result = results[area.row];
		if (line) line[area.col] = formula || text;
		if (result) result[area.col] = text;
		if (area.rows * area.cols > 1) merges.push(area);
		const { horizontal, wrap, color, format: _, ...rest } = look;
		// Text is on the left and numbers are on the right anyway.
		const isUsual = horizontal === (content.isText ? "left" : "right");
		// On web pages, text wraps anyway, and light text can be meant for a dark page.
		const wraps = isSpreadsheet ? wrap : text.includes("\n");
		const behind = brightness(look.fill ?? "#ffffff");
		const isLost =
			!isSpreadsheet && color && behind > 0.5 && Math.abs(behind - brightness(color)) < 0.2;
		const own: Look = {
			...rest,
			...(wraps ? { wrap: true } : {}),
			...(color && !isLost ? { color } : {}),
			...(horizontal && !isUsual ? { horizontal } : {}),
			...(content.format && isUsable ? { format: content.format } : {}),
		};
		const key = JSON.stringify(own);
		const entry = entries.get(key) ?? palette.push(styleOf(own, plain, usualSize)) - 1;
		entries.set(key, entry);
		for (let r = area.row; r < area.row + area.rows; r++) {
			grid[r]?.fill(entry, area.col, area.col + area.cols);
		}
	}
	return {
		contents: hasFormulas ? settleFormulas(contents, results) : contents,
		paint: { palette, grid },
		merges,
		// Addresses without a link are left alone only where somebody could have made one.
		...(isSpreadsheet || links.length > 0 ? { links } : {}),
		origin: { rows: contents.map((_, index) => index + 1), col: 1 },
	};
}
