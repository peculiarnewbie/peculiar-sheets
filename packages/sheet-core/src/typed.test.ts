import { beforeAll, describe, expect, it } from "bun:test";
import { initTestEngine } from "./testing";
import { describeMoment, readTyped, wouldChange } from "./typed";
import { Workbook } from "./workbook";

beforeAll(initTestEngine);

describe("typed values", () => {
	it("reads times, dates with times, named months and more currencies", () => {
		const expected: [string, number, string][] = [
			["12:30", 12.5 / 24, "h:mm"],
			["09:05:07", (9 * 3600 + 5 * 60 + 7) / 86400, "hh:mm:ss"],
			["2:05 PM", (14 * 60 + 5) / 1440, "h:mm AM/PM"],
			["12:15:30 am", (15 * 60 + 30) / 86400, "h:mm:ss AM/PM"],
			["2pm", 14 / 24, "h:mm AM/PM"],
			["25:30", 25.5 / 24, "[h]:mm:ss"],
			["2026-01-31 14:05", 46053 + (14 * 60 + 5) / 1440, "yyyy-mm-dd h:mm"],
			["1/31/2026 2:05 PM", 46053 + (14 * 60 + 5) / 1440, "m/dd/yyyy h:mm AM/PM"],
			["Jan 31, 2026", 46053, "mmm d, yyyy"],
			["january 5 2026", 46027, "mmmm d, yyyy"],
			["31 Jan 2026", 46053, "d mmm yyyy"],
			["31-Jan-26", 46053, "d-mmm-yy"],
			["Jan 31, 2026 9:00", 46053.375, "mmm d, yyyy h:mm"],
			["£5", 5, "[$£]#,##0"],
			["-¥1,234.50", -1234.5, "[$¥]#,##0.00"],
		];
		for (const [text, number, format] of expected) {
			const read = readTyped(text);
			expect([text, read?.format]).toEqual([text, format]);
			expect(read?.number).toBeCloseTo(number, 10);
		}
	});

	it("leaves everything else alone", () => {
		const texts = ["", "5", "1,234", "16:9", "12:75", "1:2:3:4", "13:00 PM", "0 AM", "Room 12:30"];
		texts.push("12:30 lunch", "May", "May 2026", "Jan 32, 2026", "Feb 29, 2025", "Janet 5, 2026");
		texts.push(
			"2026-02-30 10:00",
			"31/1/2026 10:00",
			"£",
			"£five",
			"=1+1",
			"'12:30",
			"2026-01-31 25:00",
		);
		for (const text of texts) expect([text, readTyped(text)]).toEqual([text, undefined]);
	});

	it("agrees with the engine about plain dates", () => {
		for (const text of [
			"1/31/2026",
			"01/05/26",
			"2026-1-5",
			"2026-01-31",
			"1-31-2026",
			"1.5.2026",
		]) {
			const book = Workbook.create("t");
			book.apply([{ t: "input", sheet: 1, cells: [[1, 1, text]] }]);
			const [[value] = []] = book.values(1, { row: 1, col: 1, rows: 1, cols: 1 });
			expect([text, readTyped(text)]).toEqual([
				text,
				{
					number: value && "number" in value ? value.number : Number.NaN,
					format: book.style(1, 1, 1).num_fmt,
					known: true,
				},
			]);
		}
	});

	it("writes a moment so that typing it gives the same moment", () => {
		expect(describeMoment(46053)).toBe("1/31/2026");
		expect(describeMoment(46053 + (14 * 3600 + 5 * 60 + 8) / 86400)).toBe("1/31/2026 14:05:08");
		expect(describeMoment(0.5)).toBe("12:00:00");
		expect(describeMoment(46052.9999999)).toBe("1/31/2026");
		for (const text of ["1/31/2026", "1/31/2026 14:05:08", "12:00:00"]) {
			expect(describeMoment(readTyped(text)?.number ?? 0)).toBe(text);
		}
	});

	it("knows which text would turn into something else when typed", () => {
		const changing = [
			"00123",
			"-5",
			"1,000",
			"5%",
			"$5",
			"€3.50",
			"1e5",
			".5",
			"12:30",
			"1/2/2026",
		];
		changing.push("true", "=A1", "+A1", "- milk", "'quoted", "#N/A", "Jan 31, 2026", " 7 ");
		for (const text of changing) expect([text, wouldChange(text)]).toEqual([text, true]);
		for (const text of [
			"milk",
			"3 apples",
			"12:30 lunch",
			"#1 fan",
			"A1",
			"16:9",
			"Truesdale",
			"1.2.3",
		]) {
			expect([text, wouldChange(text)]).toEqual([text, false]);
		}
	});
});
