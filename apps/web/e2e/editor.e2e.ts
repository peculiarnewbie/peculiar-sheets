import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { SETUP_CODE, startTestServer, type TestServer } from "../../server/src/testing";
import { type Network, startNetwork } from "./network";

// The production build on the local Workers runtime, used by people in real
// browsers. Set CHROMIUM to the browser's path if it is not the default below,
// and SCREENSHOTS to a folder to keep pictures of each step.

const EXECUTABLE = process.env.CHROMIUM ?? "/usr/bin/chromium";
const SCREENSHOTS = process.env.SCREENSHOTS;

let server: TestServer;
let browser: Browser;
let owner: BrowserContext;
let page: Page;
const problems: string[] = [];

function watch(context: BrowserContext): void {
	context.on("page", (opened) => {
		opened.on("pageerror", (error) => problems.push(String(error)));
		opened.on("console", (message) => {
			if (message.type() === "error") problems.push(message.text());
		});
		opened.setDefaultTimeout(8_000);
	});
}
async function newPerson(): Promise<BrowserContext> {
	const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
	watch(context);
	return context;
}
const shot = async (name: string, target = page) => {
	if (SCREENSHOTS) await target.screenshot({ path: `${SCREENSHOTS}/${name}.png` });
};

const cell = (address: string, target = page) => target.locator(`[data-cell="${address}"]`).first();
async function expectCell(
	address: string,
	text: string,
	target = page,
	timeout = 6_000,
): Promise<void> {
	const deadline = Date.now() + timeout;
	let actual = "";
	while (Date.now() < deadline) {
		const box = cell(address, target);
		actual = (await box.count()) > 0 ? ((await box.textContent()) ?? "") : "";
		if (actual === text) return;
		await Bun.sleep(40);
	}
	throw new Error(`${address} shows ${JSON.stringify(actual)}, expected ${JSON.stringify(text)}`);
}
async function goTo(address: string, target = page): Promise<void> {
	await target.getByLabel("Go to cell").fill(address);
	await target.keyboard.press("Enter");
}
const press = async (...keys: string[]) => {
	for (const key of keys) await page.keyboard.press(key);
};
/** Types like a person would: tabs and line ends are key presses. */
async function type(text: string, target = page): Promise<void> {
	for (const part of text.split(/([\t\n])/)) {
		if (part === "\t") await target.keyboard.press("Tab");
		else if (part === "\n") await target.keyboard.press("Enter");
		else if (part) await target.keyboard.type(part);
	}
}
const formulaBar = () => page.getByLabel("Contents of the active cell");
/** Where a cell is on screen; positions come from the headers, so blank cells work too. */
async function point(
	column: string,
	row: number,
	target = page,
): Promise<{ x: number; y: number }> {
	const across = await target
		.locator(".headers.col .header", { hasText: new RegExp(`^${column}$`) })
		.boundingBox();
	const down = await target
		.locator(".headers.row .header", { hasText: new RegExp(`^${row}$`) })
		.boundingBox();
	if (!across || !down) throw new Error(`${column}${row} is not on screen`);
	return { x: across.x + across.width / 2, y: down.y + down.height / 2 };
}
const click = async (column: string, row: number, options = {}) => {
	const { x, y } = await point(column, row);
	await page.mouse.click(x, y, options);
};
async function insertRowAbove(row: number, target = page): Promise<void> {
	const { x, y } = await point("A", row, target);
	await target.mouse.click(x, y, { button: "right" });
	await target.getByRole("menuitem", { name: "Insert row above" }).click();
}
async function drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
	await page.mouse.move(to.x, to.y);
	await page.mouse.up();
}
async function newSheet(origin = server.origin): Promise<void> {
	await page.goto(origin);
	await page.getByRole("button", { name: "New spreadsheet" }).click();
	await page.locator(".grid").waitFor();
	await page.locator(".header", { hasText: /^A$/ }).waitFor();
}

const status = (text: string) => page.getByText(text, { exact: true });
/** The document on screen, in another tab that reaches the server directly. */
async function openElsewhere(): Promise<Page> {
	const other = await owner.newPage();
	await other.goto(server.origin + new URL(page.url()).pathname);
	await other.locator(".grid").waitFor();
	return other;
}
async function leave(network: Network): Promise<void> {
	await page.goto(server.origin);
	await network.dispose();
	// The browser itself reports failed requests; the app should add nothing to that.
	const isNetwork = /^(Failed to load resource: net::|WebSocket connection to )/;
	expect(problems.splice(0).filter((problem) => !isNetwork.test(problem))).toEqual([]);
}

beforeAll(async () => {
	[server, browser] = await Promise.all([
		startTestServer(),
		chromium.launch({ executablePath: EXECUTABLE }),
	]);
	owner = await newPerson();
	page = await owner.newPage();
	await page.goto(server.origin);
	await page.getByLabel("Setup code").fill(SETUP_CODE);
	await page.getByLabel("Name").fill("Ada");
	await page.getByLabel("Email").fill("ada@example.com");
	await page.getByLabel("Password").fill("long enough pw");
	await shot("01-setup");
	await page.getByRole("button", { name: "Create account" }).click();
	await page.getByRole("button", { name: "New spreadsheet" }).waitFor();
	await shot("02-home");
}, 90_000);
afterAll(async () => {
	await browser.close();
	await server.dispose();
});
afterEach(() => {
	expect(problems.splice(0)).toEqual([]);
});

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
	await type("+1\n");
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

it("keeps edits made while the connection is gone", async () => {
	const network = await startNetwork(server.origin);
	await newSheet(network.origin);
	await type("before\n");
	await status("Saved").waitFor();
	const colleague = await openElsewhere();
	await expectCell("A1", "before", colleague);

	network.cut();
	await status("Offline").waitFor();
	await type("during\t=A1&A2\n");
	await status("Offline. Your changes will be saved when you reconnect.").waitFor();
	await expectCell("B2", "beforeduring");
	// Meanwhile someone still online moves the rows and edits one of them.
	await insertRowAbove(1, colleague);
	await goTo("C2", colleague);
	await type("elsewhere\n", colleague);
	await expectCell("A3", "", colleague);
	await shot("15-offline");

	network.restore();
	await status("Saved").waitFor();
	for (const target of [page, colleague]) {
		await expectCell("A2", "before", target);
		await expectCell("C2", "elsewhere", target);
		await expectCell("A3", "during", target);
		await expectCell("B3", "beforeduring", target);
	}
	await page.reload();
	await expectCell("A3", "during");
	await expectCell("B3", "beforeduring");

	await colleague.close();
	await leave(network);
}, 60_000);

it("does not repeat an edit whose confirmation got lost", async () => {
	const network = await startNetwork(server.origin);
	await newSheet(network.origin);
	await type("first\nsecond\n");
	await status("Saved").waitFor();
	const colleague = await openElsewhere();
	await expectCell("A2", "second", colleague);

	network.strand("replies");
	await insertRowAbove(2);
	await goTo("A2");
	await type("between\n");
	await expectCell("A3", "second", colleague); // The server has the new row.
	await status("Saving…").waitFor();
	network.cut();
	await status("Offline. Your changes will be saved when you reconnect.").waitFor();
	network.restore();
	await status("Saved").waitFor();
	for (const target of [page, colleague]) {
		await expectCell("A1", "first", target);
		await expectCell("A2", "between", target);
		await expectCell("A3", "second", target);
	}

	await colleague.close();
	await leave(network);
}, 60_000);

it("notices a connection that died without closing", async () => {
	const network = await startNetwork(server.origin);
	await newSheet(network.origin);
	await type("before\n");
	await status("Saved").waitFor();
	const colleague = await openElsewhere();

	network.strand("everything");
	await type("after\n");
	await status("Saving…").waitFor();
	await expectCell("A2", "after", colleague, 45_000);
	await status("Saved").waitFor();

	await colleague.close();
	await leave(network);
}, 60_000);

it("exports to Excel and CSV, and imports both", async () => {
	await newSheet();
	await type("Tea\t4\nTotal\t=B1*3\n");
	const save = async (name: string) => {
		await page.getByRole("button", { name: "Download" }).click();
		const waiting = page.waitForEvent("download");
		await page.getByRole("menuitem", { name }).click();
		return (await waiting).path();
	};
	const xlsx = await save("Excel (.xlsx)");
	const csv = await save("This sheet as .csv");
	expect((await readFile(csv, "utf8")).trim().split(/\r?\n/)).toEqual(["Tea,4", "Total,12"]);
	const bring = async (name: string, path: string) => {
		await page.goto(server.origin);
		const buffer = await readFile(path);
		await page.locator("input[type=file]").setInputFiles({ name, mimeType: "", buffer });
		await page.locator(".grid").waitFor();
		await expectCell("B2", "12");
		expect(await page.getByLabel("Spreadsheet name").inputValue()).toBe("Shopping list");
	};
	await bring("Shopping list.xlsx", xlsx);
	await goTo("B2");
	expect(await formulaBar().inputValue()).toBe("=B1*3");
	await bring("Shopping list.csv", csv);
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
