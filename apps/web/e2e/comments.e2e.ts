import { expect, it } from "bun:test";
import {
	click,
	expectCell,
	goTo,
	insertRowAbove,
	newPerson,
	newSheet,
	page,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

it("discusses a cell, wherever it goes", async () => {
	await newSheet();
	await type("Rent\t900\n");
	await click("B", 1, { button: "right" });
	await page.getByRole("menuitem", { name: "Comment" }).click();
	const card = page.getByRole("dialog", { name: /^Comments on/ });
	await page.getByLabel("Comment on B1").fill("Is this\nper month?");
	await shot("30-writing");
	await press("Control+Enter");
	await card.getByText("Is this").waitFor();
	await card.getByText("Ada").waitFor();

	await page.getByRole("button", { name: "Share" }).click();
	await page.getByLabel("Anyone with the link").selectOption("editor");
	await page.getByRole("button", { name: "Close" }).click();
	const guest = await (await newPerson()).newPage();
	await guest.goto(page.url());
	await expectCell("A1", "Rent", guest);
	await guest.locator(".comment-mark").waitFor();
	await insertRowAbove(1, guest);
	await goTo("B2", guest);
	await guest.getByLabel("Reply", { exact: true }).fill("Yes");
	await guest.keyboard.press("Control+Enter");
	expect(await guest.getByLabel("Delete comment").count()).toBe(0);
	await expectCell("A2", "Rent");
	await goTo("B2");
	await card.getByText("Guest").waitFor();
	await shot("31-thread");

	// Its row is deleted: the comment stays in the list, and undo puts it back.
	await click("A", 2, { button: "right" });
	await page.getByRole("menuitem", { name: "Delete row" }).click();
	await page.getByRole("button", { name: "All comments" }).click();
	const list = page.getByRole("complementary", { name: "Comments" });
	await list.getByText("on a cell that was deleted").waitFor();
	await page.getByRole("button", { name: /^Undo/ }).click();
	await goTo("D9");
	await list.getByRole("button", { name: "Sheet1, B2" }).click();
	expect(await page.getByLabel("Go to cell").inputValue()).toBe("B2");
	await shot("32-list");

	await list.getByRole("button", { name: "Resolve" }).click();
	await list.getByText("No open comments").waitFor();
	await page.locator(".comment-mark").waitFor({ state: "detached" });
	await list.getByLabel("Show resolved (1)").check();
	page.once("dialog", (dialog) => dialog.accept());
	await list.getByRole("button", { name: "Delete comment" }).click();
	await list.getByText("Is this").waitFor({ state: "detached" });
	await guest.context().close();
}, 60_000);
