import { DEFAULT_LOCALE, type Locale, Workbook } from "@peculiarnewbie/sheet-core";

export interface NumberFormat {
	label: string;
	format: string;
	/** What a cell with this format could show. */
	example: string;
}

/** 31 January 2026, five and a half minutes past two in the afternoon. */
const MOMENT = 46_053 + (14 * 60 + 5.5) / 1440;
const PARTS: Record<string, string> = { d: "dd", m: "mm", y: "yyyy" };
const ISO = "yyyy-mm-dd";

function choices(locale: Locale): { label: string; format: string; value: number }[] {
	// The engine knows neither other spaces nor groups of two digits in a format.
	const amount = (locale.currency_format.split(";")[0] ?? "")
		.replace(/\s/g, " ")
		.replace("#,##,##0", "#,##0");
	const symbols = new Set([locale.currency_symbol, "$", "€"]);
	const own = Array.from(locale.order, (letter) => PARTS[letter]).join(locale.separator);
	const date = locale.id === DEFAULT_LOCALE ? ISO : own;
	return [
		{ label: "Number", format: "#,##0.00", value: 1234.5 },
		{ label: "Whole number", format: "#,##0", value: 1234.6 },
		{ label: "Percent", format: "0.00%", value: 0.125 },
		...Array.from(symbols, (symbol) => ({
			label: `Currency (${symbol})`,
			format: amount.replace("¤", () => (symbol === "$" ? symbol : `[$${symbol}]`)),
			value: 1234.5,
		})),
		{ label: "Date", format: date, value: MOMENT },
		{ label: "Date and time", format: `${date} hh:mm`, value: MOMENT },
		...(date === ISO ? [] : [{ label: "Date (ISO)", format: ISO, value: MOMENT }]),
	];
}

const known = new Map<string, readonly NumberFormat[]>();

/** The number formats to choose from, as people with this locale know them. */
export function numberFormats(locale: Locale): readonly NumberFormat[] {
	const found = known.get(locale.id);
	if (found) return found;
	const book = Workbook.create("formats");
	const sheet = book.sheets()[0]?.id ?? 0;
	book.apply([{ t: "settings", settings: { locale: locale.id } }]);
	const area = { row: 1, col: 1, rows: 1, cols: 1 };
	const formats = choices(locale).map(({ label, format, value }) => {
		book.apply([
			{ t: "input", sheet, cells: [[1, 1, String(value)]] },
			{ t: "style", sheet, area, path: "num_fmt", value: format },
		]);
		return { label, format, example: book.displayText(sheet, 1, 1) };
	});
	book.dispose();
	const all = [{ label: "Automatic", format: "general", example: "" }, ...formats];
	known.set(locale.id, all);
	return all;
}

/** Show one decimal more or fewer. Formats without digits, such as dates, are left alone. */
export function changeDecimals(format: string, step: 1 | -1): string {
	if (format.toLowerCase() === "general") return step === 1 ? "0.0" : "0";
	return format
		.split(";")
		.map((section) => {
			const match = /0(?:\.(0+))?(?!.*0)/.exec(section);
			if (!match) return section;
			const decimals = Math.max(0, (match[1]?.length ?? 0) + step);
			const digits = decimals === 0 ? "0" : `0.${"0".repeat(decimals)}`;
			return section.slice(0, match.index) + digits + section.slice(match.index + match[0].length);
		})
		.join(";");
}
