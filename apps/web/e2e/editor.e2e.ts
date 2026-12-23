import { expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { makeXlsx } from "../../../packages/sheet-xlsx/src/testing";
import {
	cell,
	click,
	drag,
	expectCell,
	formulaBar,
	goTo,
	newPerson,
	newSheet,
	page,
	point,
	press,
	problems,
	server,
	setup,
	shot,
	type,
} from "./harness";

setup();

it("types values and formulas, and fixes them by hand", async () => {
	await newSheet();
	await type("Item\tCost\tQty\n");
	await type("Tea\t4.5\t2\nCake\t3\t4\n");
	await expectCell("B2", "4.5");
	await goTo("D2");
	await type("=B2*C2\n");
	await expectCell("D2", "9");
	// F2 edits in place; Escape leaves the cell as it was.
	await goTo("B2");
	await press("F2", "Backspace", "Backspace", "Backspace");
	await type("6");
	await press("Escape");
	await expectCell("D2", "9");
	await press("Delete");
	await expectCell("D2", "0");
	await press("Control+z");
	await expectCell("D2", "9");
	await press("Control+y");
	await expectCell("D2", "0");
	await press("Control+z");
	// In the formula bar.
	await formulaBar().click();
	await formulaBar().fill("10");
	await press("Enter");
	await expectCell("D2", "20");
	await shot("03-typed");
}, 60_000);

it("builds formulas by pointing and with suggestions", async () => {
	await newSheet();
	await type("1\n2\n3\n");
	await type("=su");
	await page.locator(".suggestions").getByText("SUM", { exact: true }).waitFor();
	await shot("04-suggestions");
	await press("ArrowDown", "ArrowUp");
	const names = await page.locator(".suggestions button").allTextContents();
	for (let i = 0; i < names.indexOf("SUM"); i++) await press("ArrowDown");
	await press("Tab");
	await drag(await point("A", 1), await point("A", 3));
	expect(await formulaBar().inputValue()).toBe("=SUM(A1:A3");
	await shot("05-pointing");
	await press("Enter"); // The missing bracket is added.
	await expectCell("A4", "6");
	// With the keyboard: two up from C4 is C2.
	await goTo("C2");
	await type("7\n");
	await goTo("C4");
	await type("=");
	await press("ArrowUp", "ArrowUp");
	await type("+1\n");
	await expectCell("C4", "8");
}, 60_000);

it("shows which cells a formula uses, in the same colours as its text", async () => {
	await newSheet();
	await type("1\t2\n3\t4\n");
	// Copied cells are outlined too, which must not look like part of the formula.
	await goTo("B1");
	await press("Control+c");
	await page.locator(".copied").waitFor();
	await goTo("D4");
	await type("=A1+SUM(A2:B2)+$A$1+");
	await click("B", 2);
	expect(await page.locator(".copied").count()).toBe(0);
	expect(await formulaBar().inputValue()).toBe("=A1+SUM(A2:B2)+$A$1+B2");

	const colored = (place: string) =>
		page
			.locator(`${place} .written span[style]`)
			.evaluateAll((parts) =>
				parts.map((part) => [part.textContent, getComputedStyle(part).color]),
			);
	const text = await colored(".cell-editor");
	expect(await colored(".formula")).toEqual(text);
	expect(text.map(([written]) => written)).toEqual(["A1", "A2:B2", "$A$1", "B2"]);
	expect(text[2]?.[1]).toBe(text[0]?.[1]);

	const outlines = await page.locator(".reference").evaluateAll((boxes) =>
		boxes.map((box) => {
			const { left, top, width, height } = box.getBoundingClientRect();
			const { borderTopColor, borderTopStyle, backgroundColor } = getComputedStyle(box);
			const isFilled = backgroundColor !== "rgba(0, 0, 0, 0)";
			const [x, y] = [left + width / 2, top + height / 2];
			return { x, y, width, borderTopColor, borderTopStyle, isFilled };
		}),
	);
	expect(outlines.map((box) => box.borderTopColor)).toEqual(
		[text[0], text[1], text[3]].map((part) => part?.[1] ?? ""),
	);
	expect(outlines.map((box) => box.borderTopStyle)).toEqual(["dashed", "dashed", "dashed"]);
	// Only the one at the caret is filled, and underlined in the text.
	expect(outlines.map((box) => box.isFilled)).toEqual([false, false, true]);
	const current = page.locator(".cell-editor .written .current");
	expect(await current.allTextContents()).toEqual(["B2"]);
	const [a1, b2] = [await point("A", 1), await point("B", 2)];
	expect(outlines[0]?.x).toBeCloseTo(a1.x, 0);
	expect(outlines[0]?.y).toBeCloseTo(a1.y, 0);
	expect(outlines[2]?.x).toBeCloseTo(b2.x, 0);
	expect((outlines[1]?.width ?? 0) / (outlines[0]?.width ?? 1)).toBeCloseTo(2, 1);
	await shot("05b-references");
	await press("Enter");
	await expectCell("D4", "13");
	expect(await page.locator(".reference").count()).toBe(0);
	// Editing it again brings the colours back.
	await goTo("D4");
	await press("F2");
	expect(await colored(".cell-editor")).toEqual(text);
	// Moving the caret into another reference marks that one.
	await press("Home", "ArrowRight", "ArrowRight");
	await page.locator(".cell-editor .written .current", { hasText: "A1" }).waitFor();
	expect(await page.locator(".reference.current").count()).toBe(1);
	await shot("05c-caret");
	await press("Escape");

	// A formula longer than the bar scrolls together with its colours.
	await formulaBar().click();
	for (let row = 1; row < 25; row++) await type(`+SUM(A${row}:B${row + 2})`);
	const heights = await page.locator(".formula").evaluate((box) => ({
		isScrolled: box.scrollTop > 0,
		layers: [...box.children].map((layer) => [layer.clientHeight, layer.scrollTop]),
	}));
	expect(heights.isScrolled).toBe(true);
	expect(heights.layers[0]).toEqual([expect.any(Number), 0]);
	expect(heights.layers[1]).toEqual(heights.layers[0] ?? []);
	await press("Escape");
}, 60_000);

it("copies, cuts, pastes and fills", async () => {
	await newSheet();
	await type("1\t=A1*2\n2\n3\n");
	await goTo("B1");
	await press("Control+c");
	await goTo("B2:B3");
	await press("Control+v");
	await expectCell("B3", "6");
	await goTo("B1:B3");
	await press("Control+x");
	await goTo("D1");
	await press("Control+v");
	await expectCell("D3", "6");
	await expectCell("B3", "");
	await press("Control+z");
	await expectCell("B3", "6");
	await expectCell("D3", "");
	// Drag the fill handle: a series continues, a formula follows its row.
	await goTo("A1:B3");
	const handle = await page.locator(".fill-handle").boundingBox();
	if (!handle) throw new Error("No fill handle");
	await drag({ x: handle.x + 4, y: handle.y + 4 }, await point("B", 6));
	await expectCell("A6", "6");
	await expectCell("B6", "12");
	await shot("06-filled");
}, 60_000);

it("pastes only values when asked", async () => {
	await newSheet();
	await type("10\n=A1/4\n=SEQUENCE(2)\n");
	await goTo("A1:A4");
	await press("Control+b", "Control+c");
	await goTo("C1");
	await press("Control+Shift+V");
	await expectCell("C2", "2.5");
	await expectCell("C4", "2");
	await goTo("C2");
	expect(await formulaBar().inputValue()).toBe("2.5");
	const weight = (address: string) =>
		cell(address).evaluate((element) => Number(getComputedStyle(element).fontWeight));
	expect([await weight("A2"), await weight("C2")]).toEqual([700, 400]);
	// Without Shift, everything comes along again.
	await goTo("E1");
	await press("Control+v");
	await expectCell("E4", "2");
	await goTo("E2");
	expect(await formulaBar().inputValue()).toBe("=E1/4");
}, 60_000);

it("understands times and dates", async () => {
	await newSheet();
	await type("12:30\n0:45\n=SUM(A1:A2)\nJan 31, 2026\n1/31/2026 2:05 PM\n=A5-A4\n");
	await expectCell("A3", "13:15");
	await expectCell("A4", "Jan 31, 2026");
	await expectCell("A5", "1/31/2026 2:05 PM");
	await expectCell("A6", "14:05");
	// A format that hides the time doesn't lose it.
	await goTo("A5");
	await page.getByRole("button", { name: "Number format" }).click();
	await page.getByRole("menuitem", { name: /^Date 2026/ }).click();
	await expectCell("A5", "2026-01-31");
	expect(await formulaBar().inputValue()).toBe("1/31/2026 14:05:00");
	await press("F2", "Enter");
	await expectCell("A5", "2026-01-31");
	await goTo("A5");
	expect(await formulaBar().inputValue()).toBe("1/31/2026 14:05:00");
	await shot("06-times");
}, 60_000);

it("formats cells", async () => {
	await newSheet();
	await type("Total\t1234.5\n");
	await goTo("A1:B1");
	await press("Control+b");
	await page.getByRole("button", { name: "Fill colour" }).click();
	await page.getByRole("button", { name: "#fff59d" }).click();
	await page.getByRole("button", { name: "Borders" }).click();
	await page.getByRole("menuitem", { name: "All borders" }).click();
	await goTo("B1");
	await page.getByRole("button", { name: "Number format" }).click();
	await shot("07-number-menu");
	await page.getByRole("menuitem", { name: /Currency \(\$\)/ }).click();
	await expectCell("B1", "$1,234.50");
	await page.getByRole("button", { name: "Fewer decimals" }).click();
	await expectCell("B1", "$1,234.5");
	const style = (await cell("A1").getAttribute("style")) ?? "";
	expect(style).toMatch(/font-weight: ?700/);
	expect(style).toMatch(/--fill: ?#fff59d/i);
	await goTo("A3:C4");
	await page.getByRole("button", { name: "Merge cells" }).click();
	await type("Merged");
	await press("Enter");
	const merged = await cell("A3").boundingBox();
	const single = await cell("A1").boundingBox();
	expect((merged?.height ?? 0) / (single?.height ?? 1)).toBeCloseTo(2, 1);
	await shot("08-formatted");
}, 60_000);

it("inserts, deletes, resizes and freezes", async () => {
	await newSheet();
	await type("a\t=B2\nb\t5\nc\t6\n");
	await click("A", 2, { button: "right" });
	await shot("09-context-menu");
	await page.getByRole("menuitem", { name: "Insert row above" }).click();
	await expectCell("B3", "5");
	await goTo("B1");
	expect(await formulaBar().inputValue()).toBe("=B3");
	const columnA = await page.locator(".headers.col .header", { hasText: /^A$/ }).boundingBox();
	if (!columnA) throw new Error("No column A");
	const edge = { x: columnA.x + columnA.width - 2, y: columnA.y + 8 };
	await drag(edge, { x: edge.x + 60, y: edge.y });
	await page.waitForFunction(
		(width) =>
			(document.querySelector(".headers.col .header")?.getBoundingClientRect().width ?? 0) >
			width + 50,
		columnA.width,
	);
	const header = await point("A", 1);
	await page.mouse.click(header.x, header.y - 22, { button: "right" });
	await page.getByRole("menuitem", { name: "Delete column" }).click();
	await expectCell("A3", "5");
	await goTo("A1");
	await page.getByRole("button", { name: "Freeze rows and columns" }).click();
	await page.getByRole("menuitem", { name: "1 row" }).click();
	await page.locator(".frozen-edge.row").waitFor();
	await page.mouse.move(400, 400);
	await page.mouse.wheel(0, 9_000);
	await page.locator(".headers.row .header", { hasText: /^360$/ }).waitFor();
	await expectCell("A1", "5");
	await shot("10-frozen");
}, 60_000);

it("works with several sheets", async () => {
	await newSheet();
	await type("41\n");
	await page.getByRole("button", { name: "Add sheet" }).click();
	await page.getByRole("tab", { name: "Sheet2", selected: true }).waitFor();
	await type("=");
	await page.getByRole("tab", { name: "Sheet1" }).click();
	await click("A", 1);
	await page.locator(".reference").waitFor();
	await type("+1");
	await page.getByRole("tab", { name: "Sheet1", selected: true }).waitFor();
	expect(await page.locator(".reference").count()).toBe(1);
	await press("Enter");
	await page.getByRole("tab", { name: "Sheet2", selected: true }).waitFor();
	await expectCell("A1", "42");
	page.once("dialog", (dialog) => dialog.accept("Summary"));
	await page.getByRole("tab", { name: "Sheet2" }).dblclick();
	await page.getByRole("tab", { name: "Summary" }).waitFor();
	page.once("dialog", (dialog) => dialog.accept());
	await page.getByRole("button", { name: "Sheet actions" }).click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page.getByRole("tab", { name: "Sheet1", selected: true }).waitFor();
	expect(await page.getByRole("tab").count()).toBe(1);
}, 60_000);

it("lets two people edit together, and guests only look", async () => {
	await newSheet();
	await page.getByLabel("Spreadsheet name").fill("Trip budget");
	await press("Enter");
	await type("Flights\t300\n");
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("editor");
	await shot("11-share");
	await page.getByRole("button", { name: "Close" }).click();

	const guests = await newPerson();
	const guest = await guests.newPage();
	await guest.goto(page.url());
	await expectCell("A1", "Flights", guest);
	expect(await guest.title()).toBe("Trip budget");
	await goTo("B2", guest);
	await page.locator(".peer").first().waitFor();
	await type("120\n", guest);
	await expectCell("B2", "120");
	// Ada inserts a row while the guest is typing in B3; the text must land in B4.
	await type("=B1+B", guest);
	await goTo("A1");
	await click("A", 1, { button: "right" });
	await page.getByRole("menuitem", { name: "Insert row above" }).click();
	await expectCell("A2", "Flights", guest);
	await type("3\n", guest);
	await expectCell("B4", "420");
	await expectCell("B4", "420", guest);
	await shot("12-together");
	await shot("13-guest", guest);

	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("viewer");
	await guest.getByText("View only").waitFor();
	expect(await guest.getByRole("toolbar").count()).toBe(0);
	await page.getByLabel("Anyone with the link").selectOption("none");
	await guest.getByLabel("Password").waitFor();
	await guests.close();
	problems.splice(0); // Losing access is reported by the browser as a 404.
}, 60_000);

it("exports to Excel and CSV, and imports both", async () => {
	await newSheet();
	await type("Tea\t4\nTotal\t=B1*3\n=SEQUENCE(2,3)\n");
	const save = async (name: string) => {
		await page.getByRole("button", { name: "Download" }).click();
		const waiting = page.waitForEvent("download");
		await page.getByRole("menuitem", { name }).click();
		return (await waiting).path();
	};
	const xlsx = await save("Excel (.xlsx)");
	const csv = await save("This sheet as .csv");
	expect((await readFile(csv, "utf8")).trim().split(/\r?\n/)).toEqual([
		"Tea,4,",
		"Total,12,",
		"1,2,3",
		"4,5,6",
	]);
	const bring = async (name: string, buffer: Buffer) => {
		await page.goto(server.origin);
		await page.locator("input[type=file]").setInputFiles({ name, mimeType: "", buffer });
		await page.locator(".grid").waitFor();
		await expectCell("B2", "12");
		expect(await page.getByLabel("Spreadsheet name").inputValue()).toBe("Shopping list");
	};
	const news = page.getByText("Not imported from this file");
	await bring("Shopping list.xlsx", await readFile(xlsx));
	await expectCell("C4", "6");
	expect(await news.count()).toBe(0);
	await goTo("B2");
	expect(await formulaBar().inputValue()).toBe("=B1*3");
	await bring("Shopping list.csv", await readFile(csv));
	const foreign = makeXlsx(
		[
			{
				name: "Shopping",
				xml: '<sheetData><row r="2"><c r="B2"><v>12</v></c></row><row r="3" hidden="1"><c r="B3"><v>13</v></c></row></sheetData>',
				relationships: { rId1: ["comments", "/xl/comments/comment1.xml"] },
			},
		],
		{ "xl/comments/comment1.xml": "<comments/>", "xl/charts/chart1.xml": "<chart/>" },
	);
	await bring("Shopping list.xlsx", Buffer.from(foreign));
	const told = (await news.textContent()) ?? "";
	expect(told).toContain("Not imported from this file: comments and charts.");
	expect(told).not.toContain("visible now");
	expect(await cell("B3").count()).toBe(0);
	await page.getByRole("button", { name: "Unhide row 3" }).click();
	await expectCell("B3", "13");
	await shot("15-import-news");
	await page.reload();
	await expectCell("B2", "12");
	expect(await news.count()).toBe(0);
}, 60_000);

it("invites people, who sign up and see what is shared with them", async () => {
	await page.goto(server.origin);
	await page.getByRole("button", { name: "Account" }).click();
	await page.getByRole("menuitem", { name: "Invite someone" }).click();
	const link = await page.getByLabel(/Send this link/).inputValue();
	const context = await newPerson();
	const bob = await context.newPage();
	await bob.goto(link);
	await bob.getByLabel("Name").fill("Bob");
	await bob.getByLabel("Email").fill("bob@example.com");
	await bob.getByLabel("Password").fill("another long pw");
	await bob.getByRole("button", { name: "Create account" }).click();
	await bob.getByText("No spreadsheets yet").waitFor();
	await page.getByRole("link", { name: "Trip budget" }).click();
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Email", { exact: true }).fill("bob@example.com");
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByLabel("Access for Bob").waitFor();
	await bob.reload();
	await bob.getByRole("link", { name: "Trip budget" }).click();
	await expectCell("A2", "Flights", bob);
	await shot("14-home-bob", bob);
	await context.close();
}, 60_000);

it("doesn't check the spelling of formulas", async () => {
	await newSheet();
	for (const name of ["Contents of the active cell", "Cell A1", "Go to cell"]) {
		const field = page.getByRole("textbox", { name, exact: true });
		expect(await field.evaluate((input: HTMLElement) => input.spellcheck)).toBe(false);
	}
});
