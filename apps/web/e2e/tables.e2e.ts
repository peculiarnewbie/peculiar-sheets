import { expect, it } from "bun:test";
import {
	cell,
	drag,
	expectCell,
	formulaBar,
	goTo,
	newPerson,
	newSheet,
	page,
	point,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

const FRUIT = "Fruit\tKg\nPlum\t3\nFig\t10\nApple\t2\nFig\t7\n";
const menuItem = async (button: string, item: string | RegExp) => {
	await page.getByRole("button", { name: button, exact: true }).click();
	await page.getByRole("menuitem", { name: item }).click();
};
const summary = () => page.getByLabel("Selected cells");
const rowNumbers = () => page.locator(".headers.row .header").allTextContents();

it("adds up the selected cells", async () => {
	await newSheet();
	await type("1.5\n2.5\ntea\n=A1/3\n");
	await goTo("A1");
	expect(await summary().count()).toBe(0);
	await drag(await point("A", 1), await point("A", 5));
	await summary().getByText("Sum 4.5", { exact: true }).waitFor();
	await summary().getByText("Average 1.5", { exact: true }).waitFor();
	await summary().getByText("Count 4", { exact: true }).waitFor();
	await shot("20-summary");
	// It follows changes to the cells while they stay selected.
	await press("Control+z");
	await summary().getByText("Sum 4", { exact: true }).waitFor();
	expect(await formulaBar().inputValue()).toBe("1.5");
}, 60_000);

it("sorts tables by one column or several", async () => {
	await newSheet();
	await type(FRUIT);
	await goTo("A3");
	await menuItem("Sort and filter", "Sort A → Z by column A");
	for (const [index, text] of ["Fruit", "Apple", "Fig", "Fig", "Plum"].entries()) {
		await expectCell(`A${index + 1}`, text);
	}
	await expectCell("B3", "10");
	await press("Control+z");
	await expectCell("A2", "Plum");
	await menuItem("Sort and filter", "Sort by several columns…");
	const dialog = page.getByRole("dialog", { name: "Sort" });
	expect(await dialog.getByLabel("The first row holds headings").isChecked()).toBe(true);
	await dialog.getByLabel("Sort by").selectOption({ label: "Fruit" });
	await dialog.getByRole("button", { name: "Add another column" }).click();
	await dialog.getByLabel("Then by").selectOption({ label: "Kg" });
	await shot("21-sort");
	await dialog.getByRole("button", { name: "Sort", exact: true }).click();
	await expectCell("B3", "7");
	await expectCell("B4", "10");
}, 60_000);

it("filters rows for everyone, and leaves hidden ones alone", async () => {
	await newSheet();
	await type(FRUIT);
	await goTo("F1");
	await type("=SUBTOTAL(9,B2:B6)\n");
	await goTo("A2");
	await menuItem("Sort and filter", "Filter");
	await page.getByRole("button", { name: "Filter column A" }).click();
	const menu = page.getByRole("dialog", { name: "Filter column A" });
	await menu.getByLabel(/^Fig/).uncheck();
	await shot("22-filter-menu");
	await menu.getByRole("button", { name: "Apply" }).click();
	await cell("A3").waitFor({ state: "detached" });
	expect((await rowNumbers()).slice(0, 4)).toEqual(["1", "2", "4", "6"]);
	await expectCell("F1", "5");

	// Arrow keys, sums, formatting and deleting pass over the hidden rows.
	await goTo("B2");
	await press("ArrowDown");
	expect(await page.getByLabel("Go to cell").inputValue()).toBe("B4");
	await goTo("B2:B6");
	await summary().getByText("Sum 5", { exact: true }).waitFor();
	await shot("23-filtered");
	await press("Delete");
	await expectCell("B2", "");

	const other = await (await newPerson()).newPage();
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("viewer");
	await page.getByRole("button", { name: "Close" }).click();
	await other.goto(page.url());
	await expectCell("A4", "Apple", other);
	expect(await cell("A3", other).count()).toBe(0);

	await menuItem("Sort and filter", "Filter");
	await expectCell("B3", "10");
	await expectCell("B5", "7", other);
	await expectCell("B4", "", other);
	await expectCell("F1", "17", other);
	await other.context().close();
}, 60_000);

it("finds and replaces", async () => {
	await newSheet();
	await type(`${FRUIT}=A3\n`);
	await goTo("A1");
	await press("Control+f");
	await page.getByLabel("Find", { exact: true }).fill("fig");
	const panel = page.getByRole("search");
	await panel.getByText("3 found").waitFor();
	await press("Enter");
	await panel.getByText("1 of 3").waitFor();
	expect(await page.getByLabel("Go to cell").inputValue()).toBe("A3");
	await press("Shift+Enter");
	await panel.getByText("3 of 3").waitFor();
	await press("Control+h");
	await page.getByLabel("Replace with").fill("Kiwi");
	await shot("24-find");
	await panel.getByRole("button", { name: "Replace all" }).click();
	await panel.getByText(/^2 cells changed\. 1 left alone/).waitFor();
	await expectCell("A3", "Kiwi");
	await expectCell("A5", "Kiwi");
	await expectCell("A6", "Kiwi");
	await press("Escape");
	await panel.waitFor({ state: "detached" });
	await press("Control+z");
	await expectCell("A3", "Fig");
}, 60_000);
