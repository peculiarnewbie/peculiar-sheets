import { beforeAll, expect, it } from "bun:test";
import { localeOf } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../../packages/sheet-core/src/testing";
import { describeNow } from "./keys";

beforeAll(initTestEngine);

it("writes the moment as people there type it, in the document's time zone", () => {
	const now = new Date("2026-01-31T20:05:09Z");
	const describe = (parts: "date" | "time" | "both", locale: string, timeZone: string) =>
		describeNow(parts, { locale: localeOf(locale), settings: { timeZone } }, now);
	expect(describe("both", "en", "UTC")).toBe("1/31/2026 8:05:09 PM");
	expect(describe("both", "en", "Asia/Tokyo")).toBe("2/1/2026 5:05:09 AM");
	expect(describe("both", "de", "Europe/Berlin")).toBe("31.1.2026 21:05:09");
	expect(describe("date", "en-GB", "Asia/Tokyo")).toBe("1/2/2026");
	expect(describe("time", "de", "Asia/Tokyo")).toBe("5:05:09");
});
