import { expect, it } from "bun:test";
import type { Page } from "playwright-core";
import {
	expectCell,
	newPerson,
	newSheet,
	owner,
	page,
	problems,
	server,
	setup,
	shot,
	type,
} from "./harness";
import { startNetwork } from "./network";

setup();

const panel = (target = page) => target.getByRole("complementary", { name: "Scripts" });
const press = (name: string, target = page) =>
	panel(target).getByRole("button", { name, exact: true }).click();
const code = (target = page) => panel(target).getByLabel("Code");
const says = (text: string, target = page) => panel(target).getByText(text, { exact: true });
const openPanel = (target = page) =>
	target.getByRole("button", { name: "Scripts", exact: true }).click();
async function expectCode(text: string, target = page): Promise<void> {
	const deadline = Date.now() + 6_000;
	let actual = "";
	while (Date.now() < deadline) {
		actual = await code(target).inputValue();
		if (actual === text) return;
		await Bun.sleep(40);
	}
	throw new Error(`The script is ${JSON.stringify(actual)}, expected ${JSON.stringify(text)}`);
}
/** The document on screen, in another tab that reaches the server directly. */
async function openElsewhere(): Promise<Page> {
	const other = await owner.newPage();
	await other.goto(server.origin + new URL(page.url()).pathname);
	await other.locator(".grid").waitFor();
	return other;
}

it("tries a script, and then runs it", async () => {
	await newSheet();
	await type("3\n4\n");
	await openPanel();
	await press("New script");
	await code().fill(`const numbers = book.range("A1:A2").values.flat();
console.log("Adding", numbers.length, "numbers");
book.range("B1").value = numbers[0] + numbers[1];`);
	await press("Try");
	await panel().getByText("1 cell would change").waitFor();
	expect(await panel().locator(".script-log").textContent()).toBe("Adding 2 numbers");
	expect(await panel().locator(".script-changes").textContent()).toBe("Sheet1!B1 → 7");
	await expectCell("B1", "");
	await shot("80-script-tried");

	await press("Run");
	await panel().getByText("1 cell changed").waitFor();
	await expectCell("B1", "7");

	await code().fill('book.range("B1").value = 1;\nbook.range("nonsense");');
	await press("Run");
	await panel().getByRole("alert").getByText("Line 2").waitFor();
	await expectCell("B1", "7");
	await shot("81-script-failed");
});

it("keeps scripts with the spreadsheet, for everyone who may edit", async () => {
	await newSheet();
	await openPanel();
	await panel().getByText("No scripts yet").waitFor();
	await shot("82-no-scripts");
	await press("New script");
	await panel().getByLabel("Script name").fill("Clean up");
	await code().fill("return 1;");
	// Nothing is lost by closing the panel right away.
	await press("Close");
	const colleague = await openElsewhere();
	await openPanel(colleague);
	await panel(colleague)
		.getByRole("button", { name: /^Clean up/ })
		.click();
	await expectCode("return 1;", colleague);

	// What one writes, the other sees.
	await code(colleague).fill("return 2;");
	await says("Saved", colleague).waitFor();
	await openPanel();
	await says("Saved").waitFor();
	await expectCode("return 2;");
	await shot("83-script-saved");
	await page.reload();
	await openPanel();
	await panel()
		.getByRole("button", { name: /^Clean up/ })
		.click();
	await expectCode("return 2;");

	// Deleting closes it everywhere, and can be undone.
	await press("All scripts", colleague);
	await press("Delete Clean up", colleague);
	await page.getByText("Somebody deleted “Clean up”.").waitFor();
	await panel().getByText("No scripts yet").waitFor();
	await shot("84-script-deleted", colleague);
	await press("Undo", colleague);
	await panel()
		.getByRole("button", { name: /^Clean up/ })
		.click();
	await expectCode("return 2;");
	await colleague.close();

	// Leaving for the version history and back changes nothing.
	await code().fill("return 3;");
	await page.getByRole("button", { name: "Version history" }).click();
	await page.getByRole("button", { name: "Back" }).click();
	await openPanel();
	await expectCode("return 3;");
	await says("Saved").waitFor();

	// Leaving altogether saves what was just written.
	await code().fill("return 4;");
	const address = page.url();
	await page.getByRole("link", { name: "Your spreadsheets" }).click();
	await page.getByRole("button", { name: "New spreadsheet" }).waitFor();
	await page.goto(address);
	await openPanel();
	await panel()
		.getByRole("button", { name: /^Clean up/ })
		.click();
	await expectCode("return 4;");
}, 60_000);

it("asks which version should stay when two people changed a script", async () => {
	const network = await startNetwork(server.origin);
	await newSheet(network.origin);
	await openPanel();
	await press("New script");
	await code().fill("both");
	await says("Saved").waitFor();
	const colleague = await openElsewhere();
	await openPanel(colleague);
	await panel(colleague)
		.getByRole("button", { name: /^Script 1/ })
		.click();
	await expectCode("both", colleague);

	const disagree = async (mine: string, theirs: string) => {
		network.cut();
		await page.getByText("Offline", { exact: true }).waitFor();
		await code().fill(mine);
		await says("Offline. This will be saved when you reconnect.").waitFor();
		await code(colleague).fill(theirs);
		await says("Saved", colleague).waitFor();
		network.restore();
		await panel().getByText("Which version should stay?").waitFor();
		expect(await code().inputValue()).toBe(mine);
		expect(await panel().locator("details pre").textContent()).toBe(theirs);
	};
	await disagree("mine", "theirs");
	await panel().getByText("Show theirs").click();
	await shot("85-script-conflict");
	await press("Keep mine");
	await says("Saved").waitFor();
	await expectCode("mine", colleague);

	await disagree("mine again", "theirs again");
	await press("Use theirs");
	await expectCode("theirs again");
	await says("Saved").waitFor();
	expect(await code(colleague).inputValue()).toBe("theirs again");

	await colleague.close();
	await page.goto(server.origin);
	await network.dispose();
	// The browser itself reports failed requests; the app should add nothing to that.
	const isNetwork = /^(Failed to load resource: |WebSocket connection to )/;
	expect(problems.splice(0).filter((problem) => !isNetwork.test(problem))).toEqual([]);
}, 60_000);

it("shows nothing of scripts to people who can only look", async () => {
	await newSheet();
	await openPanel();
	await press("New script");
	await says("Saved").waitFor();
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("viewer");
	const guests = await newPerson();
	const guest = await guests.newPage();
	await guest.goto(page.url());
	await guest.getByText("View only").waitFor();
	expect(await guest.getByRole("button", { name: "Scripts" }).count()).toBe(0);
	await guests.close();
});
