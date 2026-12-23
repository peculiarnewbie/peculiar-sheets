const list = new Intl.ListFormat("en", { type: "conjunction" });

/** What people should know after importing an Excel file, or nothing. */
export function describeLosses(found: {
	dropped: readonly string[];
	unseen: readonly string[];
	revealed: readonly string[];
}): string {
	const { dropped, unseen, revealed } = found;
	const parts = [
		dropped.length > 0 && `Not imported from this file: ${list.format(dropped)}.`,
		unseen.length > 0 && `Kept for Excel, but not shown here: ${list.format(unseen)}.`,
		revealed.length > 0 && `Hidden ${list.format(revealed)} are visible now.`,
	];
	return parts.filter(Boolean).join(" ");
}
