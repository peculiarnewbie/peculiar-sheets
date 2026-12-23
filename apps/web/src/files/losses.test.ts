import { expect, it } from "bun:test";
import { describeLosses } from "./losses";

const nothing = { dropped: [], unseen: [], revealed: [] };

it("says what an import left out", () => {
	expect(describeLosses(nothing)).toBe("");
	expect(describeLosses({ ...nothing, dropped: ["charts"] })).toBe(
		"Not imported from this file: charts.",
	);
	const found = {
		dropped: ["comments", "charts", "filters"],
		unseen: ["data bars"],
		revealed: ["sheets", "rows"],
	};
	expect(describeLosses(found)).toBe(
		"Not imported from this file: comments, charts, and filters. Kept for Excel, but not shown here: data bars. Hidden sheets and rows are visible now.",
	);
});
