// Clipboard and CSV text. Quoting follows RFC 4180, which spreadsheets also use
// for tab-separated clipboard text when a cell contains tabs, quotes or newlines.

export function parseDelimited(text: string, delimiter: "\t" | ","): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	let index = 0;
	const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	while (index < source.length) {
		const char = source.charAt(index);
		if (quoted) {
			if (char !== '"') cell += char;
			else if (source.charAt(index + 1) === '"') {
				cell += '"';
				index += 1;
			} else quoted = false;
		} else if (char === '"' && cell === "") quoted = true;
		else if (char === delimiter) {
			row.push(cell);
			cell = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && source.charAt(index + 1) === "\n") index += 1;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
		} else cell += char;
		index += 1;
	}
	// A final line break ends the last row; it does not start an empty one.
	if (cell !== "" || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}

export function formatDelimited(
	rows: readonly (readonly string[])[],
	delimiter: "\t" | ",",
): string {
	const quote = (cell: string) =>
		cell.includes(delimiter) || /["\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
	return rows.map((row) => row.map(quote).join(delimiter)).join("\n");
}
