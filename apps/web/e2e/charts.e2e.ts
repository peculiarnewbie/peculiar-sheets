import { expect, it } from "bun:test";
import {
	drag,
	expectCell,
	goTo,
	newPerson,
	newSheet,
	owner,
	page,
	point,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

const chart = (name: RegExp | string = /chart/, target = page) =>
	target.getByRole("figure", { name });
const panel = () => page.getByRole("complementary", { name: "Chart" });
const boxOf = async (name?: string) => {
	const box = await chart(name).boundingBox();
	if (!box) throw new Error("The chart is not on screen");
	return box;
};
const centre = ({ x, y, width, height }: Awaited<ReturnType<typeof boxOf>>) => ({
	x: x + width / 2,
	y: y + height / 2,
});

it("draws a table, follows its cells and changes kind", async () => {
	await newSheet();
	await type("Month\tNorth\tSouth\nJan\t1200\t800\nFeb\t900\t1100\nMar\t1600\t700\n");
	await goTo("B2");
	await page.getByRole("button", { name: "Insert chart" }).click();
	await chart("Column chart, of A1:C4").waitFor();
	const names = chart().locator(".chart-legend span");
	expect(await names.allTextContents()).toEqual(["North", "South"]);
	await shot("40-column");

	const box = await boxOf();
	await page.mouse.move(box.x + box.width - 60, box.y + box.height / 2);
	const tip = chart().locator(".chart-tip");
	await tip.getByText("Mar").waitFor();
	expect(await tip.locator("p").allTextContents()).toEqual(["1600North", "700South"]);
	await shot("41-tip");

	await panel().getByLabel("Title").fill("Sales by month");
	await press("Enter");
	for (const kind of ["Bar", "Line", "Area", "Pie", "Scatter", "Column"]) {
		await panel()
			.getByRole("button", { name: `${kind} chart` })
			.click();
		await chart(new RegExp(`Sales by month, ${kind} chart`)).waitFor();
		await shot(`42-${kind.toLowerCase()}`);
	}
	await panel().getByLabel("Stacked").check();
	await shot("43-stacked");
	await panel().getByLabel("Cells").fill("nonsense");
	await press("Tab");
	await panel().getByText("Write the cells like this: A1:C9").waitFor();
	await panel().getByLabel("Cells").fill("A1:B4");
	await press("Tab");
	await chart("Sales by month, Column chart, of A1:B4").waitFor();
	expect(await names.count()).toBe(0);

	// A change to a cell reaches the chart.
	const before = await chart().locator(".chart-plot svg").innerHTML();
	await goTo("B2");
	await type("5000\n");
	await expectCell("B2", "5000");
	await Bun.sleep(300);
	expect(await chart().locator(".chart-plot svg").innerHTML()).not.toBe(before);
}, 60_000);

it("keeps what is being typed about a chart when somebody edits a cell", async () => {
	await newSheet();
	await type("Fruit\tKg\nPlum\t3\nFig\t10\n");
	await goTo("A1");
	await page.getByRole("button", { name: "Insert chart" }).click();
	await chart("Column chart, of A1:B3").waitFor();
	const colleague = await owner.newPage();
	await colleague.goto(page.url());
	await expectCell("B2", "3", colleague);
	await panel().getByLabel("Title").fill("Half a ti");
	await goTo("B2", colleague);
	await colleague.keyboard.type("4");
	await colleague.keyboard.press("Enter");
	await expectCell("B2", "4");
	expect(await panel().getByLabel("Title").inputValue()).toBe("Half a ti");
	await press("t", "l", "e", "Enter");
	await chart("Half a title, Column chart, of A1:B3").waitFor();
	await colleague.close();
}, 60_000);

it("moves, resizes and deletes charts, for everyone", async () => {
	await newSheet();
	await type("Fruit\tKg\nPlum\t3\nFig\t10\n");
	await goTo("A1");
	await page.getByRole("button", { name: "Insert chart" }).click();
	await chart().waitFor();
	await panel().getByRole("button", { name: "Close" }).click();
	const start = await boxOf();
	await drag(centre(start), { x: centre(start).x + 90, y: centre(start).y + 60 });
	const moved = await boxOf();
	expect([moved.x - start.x, moved.y - start.y]).toEqual([90, 60]);
	await drag(
		{ x: moved.x + moved.width - 1, y: moved.y + moved.height - 1 },
		{ x: moved.x + moved.width - 101, y: moved.y + moved.height - 41 },
	);
	const resized = await boxOf();
	expect([resized.width, resized.height]).toEqual([moved.width - 100, moved.height - 40]);
	expect([resized.x, resized.y]).toEqual([moved.x, moved.y]);
	await shot("44-moved");

	// It belongs to its cell, and to the document that others see.
	const other = await newPerson();
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel(/Anyone with the link/).selectOption("viewer");
	await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
	const reader = await other.newPage();
	await reader.goto(page.url());
	await chart(/Kg|Column/, reader).waitFor();
	const theirs = await chart(/chart/, reader).boundingBox();
	await reader.mouse.click((theirs?.x ?? 0) + 50, (theirs?.y ?? 0) + 50);
	expect(await reader.locator(".chart.selected").count()).toBe(0);

	// Double clicks open the panel instead of the cell behind the chart.
	const { x, y } = centre(resized);
	await page.mouse.dblclick(x, y);
	await panel().waitFor();
	expect(
		await page.locator(".cell-editor").evaluate((field) => getComputedStyle(field).opacity),
	).toBe("0");
	await page.mouse.click(x, y);
	await press("Delete");
	await chart().waitFor({ state: "detached" });
	await chart(/chart/, reader).waitFor({ state: "detached" });
	await expectCell("B2", "3");
	await press("Control+z");
	await chart().waitFor();
	await chart(/chart/, reader).waitFor();
	await other.close();

	// Selecting a cell gives the keyboard back to it.
	await page.mouse.click(x, y);
	const cell = await point("B", 2);
	await page.mouse.click(cell.x, cell.y);
	await press("Delete");
	await expectCell("B2", "");
	expect(await chart().count()).toBe(1);
}, 60_000);
