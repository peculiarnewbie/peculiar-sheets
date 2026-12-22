export const NUMBER_FORMATS: readonly { label: string; format: string; example: string }[] = [
	{ label: "Automatic", format: "general", example: "" },
	{ label: "Number", format: "#,##0.00", example: "1,234.50" },
	{ label: "Whole number", format: "#,##0", example: "1,235" },
	{ label: "Percent", format: "0.00%", example: "12.50%" },
	{ label: "Currency ($)", format: "$#,##0.00", example: "$1,234.50" },
	{ label: "Currency (€)", format: "[$€]#,##0.00", example: "€1,234.50" },
	{ label: "Date", format: "yyyy-mm-dd", example: "2026-01-31" },
	{ label: "Date and time", format: "yyyy-mm-dd hh:mm", example: "2026-01-31 14:05" },
];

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
