import { expect, it } from "bun:test";
import {
	cell,
	drag,
	expectCell,
	formulaBar,
	goTo,
	newSheet,
	page,
	point,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

const contents = async (address: string) => {
	await goTo(address);
	return formulaBar().inputValue();
};
const selected = () => page.getByLabel("Go to cell").inputValue();
async function handle(): Promise<{ x: number; y: number }> {
	const box = await page.locator(".fill-handle").boundingBox();
	if (!box) throw new Error("No fill handle");
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

it("continues dates, days, months and numbered names", async () => {
	await newSheet();
	await type("1/30/2026\tMonday\tJan\tItem 1\t2026-01-31\t7\n");
	await goTo("E2");
	await type("2026-02-28\n");
	await goTo("A1:D1");
	await drag(await handle(), await point("A", 5));
	await expectCell("A5", "2/03/2026");
	await expectCell("B5", "Friday");
	await expectCell("C5", "May");
	await expectCell("D5", "Item 5");
	await goTo("E1:E2");
	await drag(await handle(), await point("E", 5));
	await expectCell("E3", "2026-03-31");
	await expectCell("E5", "2026-05-31");
	await goTo("F1");
	await drag(await handle(), await point("F", 3));
	await expectCell("F3", "7");
	await shot("50-series");
}, 60_000);

it("fills down to the end of the table with a double click", async () => {
	await newSheet();
	await type("1\t=A1*2\n2\n3\n4\n");
	await goTo("A6");
	await type("9\n");
	await goTo("B1");
	const { x, y } = await handle();
	await page.mouse.dblclick(x, y);
	await expectCell("B4", "8");
	expect(await selected()).toBe("B1:B4");
	await expectCell("B5", "");
	// Elsewhere, a double click still starts typing.
	const at = await point("A", 2);
	await page.mouse.dblclick(at.x, at.y);
	await type("5\n");
	await expectCell("A2", "25");
	await expectCell("B2", "50");
}, 60_000);

it("repeats cells with Ctrl+D, Ctrl+R and Ctrl+Enter", async () => {
	await newSheet();
	await type("1/30/2026\t5\n\t=B1*2\n");
	await goTo("A1:A3");
	await press("Control+d");
	await expectCell("A3", "1/30/2026");
	expect(await selected()).toBe("A1:A3");
	// With one cell selected, the one before it is repeated.
	await goTo("B3");
	await press("Control+d");
	await expectCell("B3", "20");
	await goTo("B1:D2");
	await press("Control+r");
	await expectCell("D1", "5");
	expect(await contents("D2")).toBe("=D1*2");
	await goTo("F1:G2");
	await type("=B1+1");
	await press("Control+Enter");
	await expectCell("G2", "11");
	expect(await contents("G1")).toBe("=C1+1");
	expect(await selected()).toBe("G1");
	await goTo("B2:B5");
	await press("Control+Enter");
	await expectCell("B5", "80");
	// In a single cell it still breaks the line.
	await goTo("I1");
	await type("a");
	await press("Control+Enter");
	await type("b\n");
	await expectCell("I1", "a\nb");
	// Too many cells: what was typed is still there.
	await goTo("A1:Z60000");
	await type("precious");
	await press("Control+Enter");
	await page.getByText("too much to change at once").waitFor();
	expect(await formulaBar().inputValue()).toBe("precious");
	await press("Escape");
	await shot("51-repeated");
}, 60_000);

it("doesn't reload the page while somebody types", async () => {
	await newSheet();
	await page.evaluate(() => Object.assign(window, { stayed: true }));
	await goTo("A1");
	await type("half a sen");
	await press("Control+r", "Control+d");
	await type("tence\n");
	await expectCell("A1", "half a sentence");
	await goTo("C3");
	await press("Control+r");
	expect(await page.evaluate(() => "stayed" in window)).toBe(true);
}, 60_000);

it("writes the date and time, and fixes references with F4", async () => {
	await newSheet();
	// Asked in the page, because tests run in UTC, where it can be another day.
	const today = await page.evaluate(() => new Date().toLocaleDateString("en-US"));
	await press("Control+;");
	expect(await contents("A1")).toBe(today);
	await goTo("A2");
	await press("Control+Shift+Semicolon");
	await goTo("A3");
	await press("Control+Alt+Shift+Semicolon");
	expect(await cell("A2").textContent()).toMatch(/^\d{1,2}:\d\d:\d\d [AP]M$/);
	expect(await cell("A3").textContent()).toMatch(/^\d+\/\d+\/\d{4} \d{1,2}:\d\d:\d\d [AP]M$/);
	await goTo("B1");
	await type("From ");
	await press("Control+;");
	await type(" on\n");
	expect(await contents("B1")).toMatch(/^From \d+\/\d+\/\d{4} on$/);

	await goTo("C1");
	await type("=A1");
	await press("F4");
	await type("+B2");
	await press("F4", "F4");
	expect(await formulaBar().inputValue()).toBe("=$A$1+B$2");
	await press("Escape");
}, 60_000);

it("clears formatting, aligns, and selects up to the first and last cell", async () => {
	await newSheet();
	await type("1\t2\n3\t4\n");
	await goTo("A1:B1");
	await press("Control+b", "Control+Shift+E");
	const look = () =>
		cell("A1").evaluate((element) => [
			getComputedStyle(element).fontWeight,
			element.className.includes("center"),
		]);
	expect(await look()).toEqual(["700", true]);
	await press("Control+\\");
	await page.waitForFunction(
		() => !document.querySelector('[data-cell="A1"]')?.className.includes("center"),
	);
	expect(await look()).toEqual(["400", false]);
	await expectCell("A1", "1");
	await press("Control+z");
	expect(await look()).toEqual(["700", true]);
	await goTo("B2");
	await press("Control+Shift+Home");
	expect(await selected()).toBe("A1:B2");
	await goTo("A1");
	await press("Control+Shift+End");
	expect(await selected()).toBe("A1:B2");
	await press("Control+End");
	expect(await selected()).toBe("B2");
}, 60_000);
