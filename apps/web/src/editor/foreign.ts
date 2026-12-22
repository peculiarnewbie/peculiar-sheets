import {
	type CellInput,
	type Locale,
	readLocal,
	readTyped,
	Workbook,
	wouldChange,
} from "@peculiarnewbie/sheet-core";

// Making sense of cells from other spreadsheet apps.

/** What Office calls some formats in CSS. */
const NAMED: Record<string, string> = {
	fixed: "0.00",
	standard: "#,##0.00",
	percent: "0.00%",
	scientific: "0.00E+00",
	"short date": "m/d/yyyy",
	"medium date": "d-mmm-yy",
	"long date": "dddd, mmmm d, yyyy",
	"general date": "m/d/yyyy h:mm",
	"short time": "h:mm",
	"medium time": "h:mm AM/PM",
	"long time": "h:mm:ss AM/PM",
};

/** The number format in the value of `mso-number-format`; undefined for the general one. */
export function officeFormat(css: string): string | undefined {
	const text = css
		.trim()
		.replace(/^(["'])(.*)\1$/s, "$2")
		// Office always writes four digits, and doesn't mind what follows them.
		.replace(/\\([0-9a-f]{4})|\\(.)/gi, (_, code?: string, char?: string) =>
			code ? String.fromCharCode(Number.parseInt(code, 16)) : (char ?? ""),
		);
	const name = text.toLowerCase();
	return name === "" || name === "general" ? undefined : (NAMED[name] ?? text);
}

const AMOUNT = /^(-?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(e[-+]?\d+)?(%?)$/i;
const DAY_AND_MONTH = /^(\d{1,2})([/.-])(\d{1,2})(?=\2)/;

/** Text that stays text when it is typed. */
export const asText = (text: string) => (wouldChange(text) ? `'${text}` : text);

/** What to type for a cell that shows `text` in this format, in an app with this locale. */
export function readShown(text: string, format: string, locale: Locale): string {
	if (format === "@") return asText(text);
	const local = readLocal(text, locale);
	// A date or an amount of money, whose own format takes the place of what it says.
	if (local.format !== undefined) return local.text;
	const [positive = ""] = format.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").split(";");
	const dayFirst = /^[^dmy]*d+[^dmy]+m/i.test(positive) && !/mmm/i.test(positive);
	const moment = readTyped(dayFirst ? text.replace(DAY_AND_MONTH, "$3$2$1") : text);
	if (moment) return String(moment.number);
	// Whatever a format puts around the digits: currencies, units, spaces to line them up.
	const bare = text.replace(/[\s$€£¥]/g, "");
	const isNegative = /^\(.*\)$/.test(bare);
	const [, sign, digits = "", exponent = "", percent] =
		AMOUNT.exec(readLocal(isNegative ? bare.slice(1, -1) : bare, locale).text) ?? [];
	if (sign === undefined) return local.text;
	const amount = Number(digits.replaceAll(",", "") + exponent) / (percent ? 100 : 1);
	return String(Number((isNegative || sign ? -amount : amount).toPrecision(15)));
}

/** Those of the formats that the engine can show numbers in. */
export function usableFormats(formats: Iterable<string>): Set<string> {
	const book = Workbook.create("formats");
	const sheet = book.sheets()[0]?.id ?? 0;
	const area = { row: 1, col: 1, rows: 1, cols: 1 };
	const usable = new Set<string>();
	for (const value of new Set(formats)) {
		book.apply([
			{ t: "input", sheet, cells: [[1, 1, "1"]] },
			{ t: "style", sheet, area, path: "num_fmt", value },
		]);
		if (!book.displayText(sheet, 1, 1).startsWith("#VALUE!")) usable.add(value);
	}
	book.dispose();
	return usable;
}

function isSame(result: string, expected: string): boolean {
	if (result === expected) return true;
	const [a, b] = [Number(result), Number(expected)];
	return expected !== "" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
}

/**
 * Other apps know other functions. So a formula is only kept if it gives the result it had
 * there, and that result takes its place otherwise. The block's first cell is A1.
 */
export function settleFormulas(
	contents: readonly string[][],
	/** What each formula gave, as it would be typed. */
	expected: readonly string[][],
): string[][] {
	let settled = contents.map((row) => [...row]);
	// A formula that is replaced may change what others give.
	for (let changed = true; changed; ) {
		changed = false;
		const book = Workbook.create("formulas");
		const sheet = book.sheets()[0]?.id ?? 0;
		const cells = settled.flatMap((row, r) =>
			row.map((text, c): CellInput => [r + 1, c + 1, text]).filter(([, , text]) => text !== ""),
		);
		if (!cells.some(([, , text]) => text.startsWith("="))) return settled;
		book.apply([{ t: "input", sheet, cells }]);
		const area = { row: 1, col: 1, rows: settled.length, cols: settled[0]?.length ?? 1 };
		const results = book.values(sheet, area);
		book.dispose();
		settled = settled.map((row, r) =>
			row.map((text, c) => {
				if (!text.startsWith("=")) return text;
				const value = results[r]?.[c] ?? { kind: "empty" };
				let given = "";
				if ("number" in value) given = String(value.number);
				else if ("text" in value) given = value.kind === "text" ? asText(value.text) : value.text;
				const wanted = expected[r]?.[c] ?? "";
				if (isSame(given, wanted)) return text;
				changed = true;
				return wanted;
			}),
		);
	}
	return settled;
}
