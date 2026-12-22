import { expect, it } from "bun:test";
import type { Page } from "playwright-core";
import {
	expectCell,
	goTo,
	insertRowAbove,
	newSheet,
	owner,
	page,
	problems,
	server,
	setup,
	shot,
	type,
} from "./harness";
import { type Network, startNetwork } from "./network";

setup();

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

it("shows a spreadsheet before the connection is made, if that can't be out of date", async () => {
	const visitor = await owner.newPage();
	/** Connections open but nothing ever answers. */
	await visitor.routeWebSocket(/\/live$/, () => {});
	await visitor.goto(server.origin);
	await visitor.getByRole("button", { name: "New spreadsheet" }).click();
	await visitor.locator(".grid").waitFor();
	expect(await visitor.getByLabel("Spreadsheet name").inputValue()).toBe("Untitled spreadsheet");
	await visitor.getByText("Saved", { exact: true }).waitFor();
	await type("mine\n", visitor);
	await expectCell("A1", "mine", visitor);
	await visitor.getByText("Saving…", { exact: true }).waitFor();
	const { pathname } = new URL(visitor.url());

	// Somebody else's edit is not in the stored version yet, so now it has to wait.
	await page.goto(server.origin + pathname);
	await page.locator(".grid").waitFor();
	await type("theirs\n");
	await page.getByText("Saved", { exact: true }).waitFor();
	const late = await owner.newPage();
	await late.routeWebSocket(/\/live$/, () => {});
	await late.goto(server.origin + pathname);
	await late.getByText("Loading…").waitFor();
	await late.waitForTimeout(500);
	expect(await late.locator(".grid").count()).toBe(0);
	await late.close();
	await visitor.close();
}, 60_000);
