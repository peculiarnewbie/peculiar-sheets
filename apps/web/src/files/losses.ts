const list = new Intl.ListFormat("en", { type: "conjunction" });

/** What people should know after importing an Excel file, or nothing. */
export function describeLosses(dropped: readonly string[], revealed: boolean): string {
	const parts = [
		dropped.length > 0 && `Not imported from this file: ${list.format(dropped)}.`,
		revealed && "Rows, columns or sheets that were hidden are visible now.",
	];
	return parts.filter(Boolean).join(" ");
}
