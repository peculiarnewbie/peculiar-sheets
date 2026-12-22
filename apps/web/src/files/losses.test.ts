import { expect, it } from "bun:test";
import { describeLosses } from "./losses";

it("says what an import left out", () => {
	expect(describeLosses([], false)).toBe("");
	expect(describeLosses(["charts"], false)).toBe("Not imported from this file: charts.");
	expect(describeLosses(["comments", "charts", "filters"], true)).toBe(
		"Not imported from this file: comments, charts, and filters. Rows, columns or sheets that were hidden are visible now.",
	);
});
