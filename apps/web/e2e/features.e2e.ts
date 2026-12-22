import { describe, expect, it } from "bun:test";
import {
	cell,
	click,
	drag,
	expectCell,
	formulaBar,
	goTo,
	newPerson,
	newSheet,
	owner,
	page,
	press,
	server,
	setup,
	shot,
	type,
} from "./harness";

setup();

const selected = () => page.getByLabel("Go to cell").inputValue();
const tool = (name: string) => page.getByRole("button", { name, exact: true });
const menu = (name: string) => page.getByRole("menuitem", { name, exact: true });
const headers = (axis: "row" | "col") =>
	page.locator(`.headers.${axis} .header`).evaluateAll((all) =>
		all
			.map((header) => ({
				text: header.textContent ?? "",
				at: header.getBoundingClientRect().top + header.getBoundingClientRect().left,
			}))
			.sort((a, b) => a.at - b.at)
			.map(({ text }) => text),
	);
const fill = (address: string) =>
	cell(address).evaluate((box) => getComputedStyle(box).getPropertyValue("--fill"));
/** Waits for what is not there at once, such as a repainted cell. */
async function eventually<T>(read: () => Promise<T>, expected: T): Promise<void> {
	const deadline = Date.now() + 5_000;
	let actual = await read();
	while (Date.now() < deadline && !Bun.deepEquals(actual, expected)) {
		await Bun.sleep(40);
		actual = await read();
	}
	expect(actual).toEqual(expected);
}
async function rightClickHeader(name: string, axis: "row" | "col"): Promise<void> {
	const header = page.locator(`.headers.${axis} .header`, { hasText: new RegExp(`^${name}$`) });
	await header.click({ button: "right" });
}

describe("hiding", () => {
	it("hides rows and columns, and shows them again from the headers", async () => {
		await newSheet();
		await type("a\t1\tx\nb\t2\ty\nc\t3\tz\nd\t4\t=SUM(B1:B4)\n");
		// Rows 2 and 3, by their headers.
		const from = await page.locator(".headers.row .header", { hasText: /^2$/ }).boundingBox();
		const to = await page.locator(".headers.row .header", { hasText: /^3$/ }).boundingBox();
		if (!from || !to) throw new Error("No headers");
		await drag({ x: from.x + 20, y: from.y + 8 }, { x: to.x + 20, y: to.y + 8 });
		await rightClickHeader("3", "row");
		await menu("Hide 2 rows").click();
		await eventually(async () => (await headers("row")).slice(0, 3), ["1", "4", "5"]);
		expect(await selected()).toBe("A4");
		// Hidden cells still count, and the arrow keys pass over them.
		await expectCell("C4", "10");
		await press("ArrowUp");
		expect(await selected()).toBe("A1");
		await rightClickHeader("B", "col");
		await menu("Hide column").click();
		await eventually(async () => (await headers("col")).slice(0, 3), ["A", "C", "D"]);
		// Nothing of what is hidden may show in the gap.
		expect(await cell("B4").count()).toBe(0);
		await shot("60-hidden");
		await tool("Unhide rows 2–3").click();
		await eventually(async () => (await headers("row")).slice(0, 3), ["1", "2", "3"]);
		await tool("Unhide column B").click();
		await expectCell("B2", "2");
		// With the menu: over a selection that has hidden rows in it.
		await goTo("A2");
		await press("Control+Alt+9");
		await eventually(async () => (await headers("row")).slice(0, 2), ["1", "3"]);
		await goTo("A1:A4");
		await click("A", 1, { button: "right" });
		await menu("Unhide rows").click();
		await eventually(async () => (await headers("row")).slice(0, 2), ["1", "2"]);
		await press("Control+z");
		await eventually(async () => (await headers("row")).slice(0, 2), ["1", "3"]);
	}, 60_000);

	it("keeps rows hidden for everybody, and when others are resized", async () => {
		await newSheet();
		await type("a\nb\nc\nd\n");
		await goTo("A3");
		await press("Control+Alt+9");
		await goTo("1:5");
		const edge = await page.locator(".headers.row .header", { hasText: /^2$/ }).boundingBox();
		if (!edge) throw new Error("No header");
		const y = edge.y + edge.height - 2;
		await drag({ x: edge.x + 30, y }, { x: edge.x + 30, y: y + 20 });
		await eventually(async () => (await headers("row")).slice(0, 3), ["1", "2", "4"]);
		const other = await owner.newPage();
		await other.goto(page.url());
		await expectCell("A4", "d", other);
		expect(await cell("A3", other).count()).toBe(0);
		await other.close();
	}, 60_000);
});

it("takes a merged cell for one, wherever it is clicked", async () => {
	await newSheet();
	await type("whole\tb\nc\td\n");
	await goTo("A1:B2");
	await tool("Merge cells").click();
	await goTo("D4");
	await click("B", 2);
	expect(await formulaBar().inputValue()).toBe("whole");
	expect(await selected()).toBe("A1");
	// It stays in sight when its first row or column is hidden.
	await tool("Merge cells").click();
	await press("Control+Alt+9");
	await goTo("A1");
	await press("Control+Alt+0");
	await goTo("A1:B2");
	await tool("Merge cells").click();
	await expectCell("A1", "whole");
	expect(await headers("row")).not.toContain("1");
	expect(await headers("col")).not.toContain("A");
	await shot("60-merged");
	await click("B", 2);
	await type("again\n");
	await expectCell("A1", "again");
}, 60_000);

describe("links", () => {
	it("are made with Ctrl+K, shown on their cell, changed and removed", async () => {
		await newSheet();
		await type("Our site\n");
		await goTo("A1");
		await press("Control+k");
		await expectFocus("Link");
		expect(await page.getByLabel("Text", { exact: true }).inputValue()).toBe("Our site");
		await shot("61-link-form");
		await page.getByLabel("Link", { exact: true }).fill("not an address");
		await press("Enter");
		await page.getByText("Write a web address").waitFor();
		await page.getByLabel("Link", { exact: true }).fill("example.com/a");
		await press("Enter");
		const link = page.getByRole("link", { name: "https://example.com/a" });
		expect(await link.getAttribute("href")).toBe("https://example.com/a");
		expect(await link.getAttribute("rel")).toBe("noopener noreferrer");
		await shot("62-link");
		expect(await cell("A1").evaluate((box) => getComputedStyle(box).textDecorationLine)).toBe(
			"underline",
		);
		// Typing goes to the grid again.
		await press("ArrowDown");
		await link.waitFor({ state: "detached" });
		await press("ArrowUp");
		await tool("Remove link").click();
		await link.waitFor({ state: "detached" });
		await expectCell("A1", "Our site");
		await press("Control+z");
		await link.waitFor();
	}, 60_000);

	it("lead to other cells, and keep doing so when those move", async () => {
		await newSheet();
		await tool("Add sheet").click();
		await page.getByRole("tab", { name: "Sheet2" }).waitFor();
		await goTo("C5");
		await type("here\n");
		await page.getByRole("tab", { name: "Sheet1" }).click();
		await goTo("B2");
		await tool("Insert link").click();
		await page.getByLabel("Text", { exact: true }).fill("There");
		await page.getByLabel("Link", { exact: true }).fill("Sheet2!C5");
		await tool("Apply").click();
		await expectCell("B2", "There");
		await page.getByRole("tab", { name: "Sheet2" }).click();
		await rightClickHeader("2", "row");
		await menu("Insert row above").click();
		await page.getByRole("tab", { name: "Sheet1" }).click();
		await page.locator(".link-card").getByRole("button", { name: "Sheet2!C6" }).click();
		expect(await selected()).toBe("C6");
		expect(await formulaBar().inputValue()).toBe("here");
		// An address typed into a cell is a link right away.
		await goTo("D1");
		await type("www.example.org\n");
		await goTo("D1");
		await page.getByRole("link", { name: "example.org" }).waitFor();
		await type("plain\n");
		await goTo("D1");
		await page.locator(".link-card").waitFor({ state: "detached" });
	}, 60_000);

	it("only open what is safe to open", async () => {
		await newSheet();
		await goTo("A1");
		await press("Control+k");
		await page.getByLabel("Link", { exact: true }).fill("javascript:alert(1)");
		await press("Enter");
		await page.getByText("Write a web address").waitFor();
		await press("Escape");
		await page.locator(".link-card").waitFor({ state: "detached" });
		await type("x\n");
		await expectCell("A1", "x");
	}, 60_000);
});

describe("named ranges", () => {
	it("are given in the name box and used in formulas", async () => {
		await newSheet();
		await type("1\n2\n3\n");
		await goTo("A1:A3");
		await goTo("prices");
		expect(await selected()).toBe("prices");
		await goTo("C1");
		await type("=SUM(pri");
		await page.locator(".suggestions", { hasText: "Named range" }).waitFor();
		await shot("63-name-suggested");
		await press("Tab");
		await type("\n");
		await expectCell("C1", "6");
		await tool("Named ranges").click();
		await shot("64-names-menu");
		await page.getByRole("menuitem", { name: "prices" }).click();
		expect(await selected()).toBe("prices");
	}, 60_000);

	it("are managed in their panel", async () => {
		await newSheet();
		await type("5\t7\n");
		await tool("Named ranges").click();
		await menu("Manage named ranges…").click();
		const panel = page.getByRole("complementary", { name: "Named ranges" });
		await panel.getByText("No named ranges yet").waitFor();
		await goTo("B1");
		await panel.getByRole("button", { name: "Add a named range" }).click();
		expect(await panel.getByLabel("Cells, or a formula").inputValue()).toBe("Sheet1!B1");
		await panel.getByLabel("Name", { exact: true }).fill("A1");
		await panel.getByRole("button", { name: "Done" }).click();
		await panel.getByText("don't look like a cell").waitFor();
		await panel.getByLabel("Name", { exact: true }).fill("rate");
		await panel.getByRole("button", { name: "Done" }).click();
		await panel.getByText("Sheet1!B1").waitFor();
		await goTo("C1");
		await type("=rate*2\n");
		await expectCell("C1", "14");
		await shot("65-names");
		// A new name takes its formulas along.
		await panel.getByRole("button", { name: "Edit rate" }).click();
		await panel.getByLabel("Name", { exact: true }).fill("share");
		await panel.getByLabel("Cells, or a formula").fill("A1");
		await panel.getByRole("button", { name: "Done" }).click();
		await expectCell("C1", "10");
		await goTo("C1");
		expect(await formulaBar().inputValue()).toBe("=share*2");
		await panel.getByRole("button", { name: "Delete share" }).click();
		await expectCell("C1", "#NAME?");
	}, 60_000);
});

describe("conditional formatting", () => {
	it("colours cells by what they hold, for everybody", async () => {
		await newSheet();
		await type("5\n50\n500\nDone\n");
		await goTo("A1:A4");
		await tool("Conditional formatting").click();
		const panel = page.getByRole("complementary", { name: "Conditional formatting" });
		await panel.getByRole("button", { name: "Add a rule" }).click();
		expect(await panel.getByLabel("Cells", { exact: true }).inputValue()).toBe("A1:A4");
		await panel.getByLabel("Format cells if").selectOption({ label: "Is greater than" });
		await panel.getByRole("button", { name: "Done" }).click();
		await panel.getByText("Write what to compare the cells with.").waitFor();
		await panel.getByLabel("Value", { exact: true }).fill("10");
		await shot("66-rule-form");
		await panel.getByRole("button", { name: "Done" }).click();
		await panel.getByText("Is greater than 10").waitFor();
		await eventually(() => fill("A2"), "#b7e1cd");
		await eventually(() => fill("A3"), "#b7e1cd");
		expect(await fill("A1")).toBe("");
		// A second rule, whose text wins only where the first says nothing.
		await panel.getByRole("button", { name: "Add a rule" }).click();
		await panel.getByLabel("Format cells if").selectOption({ label: "Is equal to" });
		await panel.getByLabel("Value", { exact: true }).fill("Done");
		await panel.getByRole("button", { name: "Bold" }).click();
		await panel.getByRole("button", { name: "Fill colour" }).click();
		await shot("67-rule-colours");
		await panel.getByRole("button", { name: "#ef9a9a" }).click();
		await panel.getByRole("button", { name: "Done" }).click();
		await eventually(() => fill("A4"), "#ef9a9a");
		await shot("68-rules");
		const other = await owner.newPage();
		await other.goto(page.url());
		await expectCell("A4", "Done", other);
		expect(
			await cell("A4", other).evaluate((box) => getComputedStyle(box).getPropertyValue("--fill")),
		).toBe("#ef9a9a");
		await other.close();
	}, 60_000);

	it("has colour scales, an order, and formulas", async () => {
		await newSheet();
		await type("1\t1\n2\t5\n3\t9\n");
		await goTo("A1:A3");
		await tool("Conditional formatting").click();
		const panel = page.getByRole("complementary", { name: "Conditional formatting" });
		const add = panel.getByRole("button", { name: "Add a rule" });
		const done = panel.getByRole("button", { name: "Done" });
		await add.click();
		await panel.getByRole("button", { name: "Colour scale" }).click();
		await panel.getByRole("button", { name: "Scale #ffffff to #57bb8a" }).click();
		await shot("69-scale");
		await done.click();
		await eventually(() => fill("A3"), "#57bb8a");
		await add.click();
		await panel.getByLabel("Format cells if").selectOption({ label: "Custom formula is" });
		await panel.getByLabel("Value", { exact: true }).fill("=$B1>");
		await done.click();
		await panel.getByText("This formula has a mistake.").waitFor();
		await panel.getByLabel("Value", { exact: true }).fill("=$B1>4");
		await done.click();
		await panel.getByText("Custom formula is =$B1>4").waitFor();
		expect(await fill("A3")).toBe("#57bb8a");
		// First in the list wins.
		await panel.getByRole("button", { name: "Move up" }).nth(1).click();
		await eventually(() => fill("A3"), "#b7e1cd");
		await eventually(() => fill("A2"), "#b7e1cd");
		await shot("70-order");
		await panel.getByRole("button", { name: /Custom formula/ }).click();
		await panel.getByLabel("Cells", { exact: true }).fill("A3:B3");
		await done.click();
		// The formula is as typed, so it now looks at row 1 for the cells in row 3.
		await eventually(() => fill("B3"), "");
		await panel.getByRole("button", { name: "Delete rule" }).first().click();
		await eventually(() => fill("A3"), "#57bb8a");
		await press("Control+z");
	}, 60_000);
});

describe("settings", () => {
	it("read and show numbers and dates as in the chosen locale", async () => {
		await newSheet();
		await type("1234.5\t31/1/2026\n");
		await tool("Settings").click();
		await page.getByLabel("Locale").selectOption({ label: "German (Germany)" });
		await page.getByLabel("Time zone").selectOption("Asia/Tokyo");
		await page.getByText("1.234,50 and 31.1.2026").waitFor();
		await shot("71-settings");
		await tool("Save").click();
		// Only then does the grid get the focus back. Nobody types before that, but a test can.
		await page.locator("dialog").waitFor({ state: "detached" });
		await expectCell("A1", "1234,5");
		await goTo("A2");
		await type("1.234,50\t31.1.2026\t=SUM(A2;1,5)\n");
		await expectCell("A2", "1.234,50");
		await expectCell("B2", "31.1.2026");
		await expectCell("C2", "1.236,00");
		await goTo("D2");
		await type("=B2+1\n");
		await expectCell("D2", "01.2.2026");
		await goTo("C2");
		expect(await formulaBar().inputValue()).toBe("=SUM(A2;1,5)");
		await shot("72-german");
		// Somebody else sees the same without choosing anything.
		const other = await owner.newPage();
		await other.goto(page.url());
		await expectCell("A2", "1.234,50", other);
		await other.close();
		await tool("Settings").click();
		expect(await page.getByLabel("Locale").inputValue()).toBe("de");
		expect(await page.getByLabel("Time zone").inputValue()).toBe("Asia/Tokyo");
		await tool("Cancel").click();
	}, 60_000);
});

it("shows links and names to somebody who may only look", async () => {
	await newSheet();
	await type("www.example.org\t2\n");
	await goTo("B1");
	await goTo("two");
	await tool("Conditional formatting").click();
	await page.getByRole("button", { name: "Close" }).click();
	const id = page.url().split("/d/")[1];
	await page.evaluate(async (document) => {
		await fetch(`/api/documents/${document}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ linkAccess: "viewer" }),
		});
	}, id);
	const visitor = await newPerson();
	const seen = await visitor.newPage();
	await seen.goto(`${server.origin}/d/${id}`);
	await expectCell("B1", "2", seen);
	await goTo("A1", seen);
	await seen.getByRole("link", { name: "example.org" }).waitFor();
	expect(await seen.getByRole("button", { name: "Edit link" }).count()).toBe(0);
	expect(await seen.getByRole("button", { name: "Settings" }).count()).toBe(0);
	await seen.getByRole("button", { name: "Named ranges" }).click();
	await seen.getByRole("menuitem", { name: "two" }).click();
	expect(await seen.getByLabel("Go to cell").inputValue()).toBe("two");
	await shot("73-viewer", seen);
	await visitor.close();
}, 60_000);

async function expectFocus(label: string): Promise<void> {
	const field = page.getByLabel(label, { exact: true });
	await field.waitFor();
	expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
}
