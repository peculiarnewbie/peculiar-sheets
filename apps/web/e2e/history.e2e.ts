import { expect, it } from "bun:test";
import {
	cell,
	expectCell,
	formulaBar,
	goTo,
	newPerson,
	newSheet,
	page,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

it("shows earlier versions and brings one back", async () => {
	await newSheet();
	await type("Rent\t900\nFood\t400\nSum\t=SUM(B1:B2)\n");
	await expectCell("B3", "1300");
	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("editor");
	await page.getByRole("button", { name: "Close" }).click();
	const other = await newPerson();
	const guest = await other.newPage();
	await guest.goto(page.url());
	await expectCell("B3", "1300", guest);
	await goTo("B1", guest);
	await type("950\n", guest);
	await expectCell("B3", "1350");

	const list = page.getByRole("complementary", { name: "Version history" });
	const open = () => page.getByRole("button", { name: "Version history" }).click();
	const restore = page.getByRole("button", { name: "Restore this version" });
	await open();
	await list.getByRole("button", { name: /current version.*Ada.*Guest|Guest.*Ada/ }).waitFor();
	await expectCell("B3", "1350");
	expect(await restore.count()).toBe(0);
	await shot("50-history");
	// Nothing can be changed here.
	await cell("B1").click({ force: true });
	await page.keyboard.type("x");
	await expectCell("B1", "950");
	await list.getByRole("button", { name: /As it was created/ }).click();
	await restore.waitFor();
	await expectCell("B3", "");
	await shot("51-beginning");
	await page.getByRole("button", { name: "Back" }).click();
	await expectCell("B3", "1350");

	await open();
	await list.getByRole("button", { name: /As it was created/ }).click();
	await expectCell("B3", "");
	await restore.click();
	for (const view of [page, guest]) {
		await view.getByRole("alert").filter({ hasText: "went back to an earlier version" }).waitFor();
		await expectCell("B3", "", view);
		await view.getByLabel("Go to cell").waitFor();
	}
	await shot("52-restored");
	await type("new", guest);
	await guest.keyboard.press("Enter");
	await expectCell("A1", "new");

	// The version that was replaced can come back just the same.
	await open();
	await list.getByText("Went back to the beginning").waitFor();
	await shot("53-list");
	await list.locator(".version").nth(2).click();
	await expectCell("B3", "1350");
	await restore.click();
	await page.getByLabel("Go to cell").waitFor();
	await expectCell("B3", "1350");
	await goTo("B3");
	expect(await formulaBar().inputValue()).toBe("=SUM(B1:B2)");
	await press("Escape");
	await other.close();
}, 60_000);
