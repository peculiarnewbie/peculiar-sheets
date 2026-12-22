import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { SETUP_CODE, startTestServer, type TestServer } from "../../server/src/testing";

// The production build on the local Workers runtime, used by people in real
// browsers. Set CHROMIUM to the browser's path if it is not the default below,
// and SCREENSHOTS to a folder to keep pictures of each step.

const EXECUTABLE = process.env.CHROMIUM ?? "/usr/bin/chromium";
const SCREENSHOTS = process.env.SCREENSHOTS;

export let server: TestServer;
export let browser: Browser;
export let owner: BrowserContext;
export let page: Page;
/** Errors the page reported. Each test has to leave this empty. */
export const problems: string[] = [];

function watch(context: BrowserContext): void {
	context.on("page", (opened) => {
		opened.on("pageerror", (error) => problems.push(String(error)));
		opened.on("console", (message) => {
			if (message.type() === "error") problems.push(message.text());
		});
		opened.setDefaultTimeout(8_000);
	});
}
export async function newPerson(): Promise<BrowserContext> {
	const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
	watch(context);
	return context;
}
export const shot = async (name: string, target = page) => {
	if (SCREENSHOTS) await target.screenshot({ path: `${SCREENSHOTS}/${name}.png` });
};

export const cell = (address: string, target = page) =>
	target.locator(`[data-cell="${address}"]`).first();
export async function expectCell(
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
export async function goTo(address: string, target = page): Promise<void> {
	await target.getByLabel("Go to cell").fill(address);
	await target.keyboard.press("Enter");
}
export const press = async (...keys: string[]) => {
	for (const key of keys) await page.keyboard.press(key);
};
/** Types like a person would: tabs and line ends are key presses. */
export async function type(text: string, target = page): Promise<void> {
	for (const part of text.split(/([\t\n])/)) {
		if (part === "\t") await target.keyboard.press("Tab");
		else if (part === "\n") await target.keyboard.press("Enter");
		else if (part) await target.keyboard.type(part);
	}
}
export const formulaBar = () => page.getByLabel("Contents of the active cell");
/** Where a cell is on screen; positions come from the headers, so blank cells work too. */
export async function point(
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
export const click = async (column: string, row: number, options = {}) => {
	const { x, y } = await point(column, row);
	await page.mouse.click(x, y, options);
};
export async function insertRowAbove(row: number, target = page): Promise<void> {
	const { x, y } = await point("A", row, target);
	await target.mouse.click(x, y, { button: "right" });
	await target.getByRole("menuitem", { name: "Insert row above" }).click();
}
export async function drag(
	from: { x: number; y: number },
	to: { x: number; y: number },
): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
	await page.mouse.move(to.x, to.y);
	await page.mouse.up();
}
export async function newSheet(origin = server.origin): Promise<void> {
	await page.goto(origin);
	await page.getByRole("button", { name: "New spreadsheet" }).click();
	await page.locator(".grid").waitFor();
	await page.locator(".header", { hasText: /^A$/ }).waitFor();
}

/** Starts a server and a browser with one person signed in. Call once per file. */
export function setup(): void {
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
	}, 30_000);
	afterEach(() => {
		expect(problems.splice(0)).toEqual([]);
	});
}
