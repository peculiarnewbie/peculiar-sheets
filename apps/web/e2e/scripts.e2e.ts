import { expect, it } from "bun:test";
import { expectCell, newSheet, page, setup, shot, type } from "./harness";

setup();

const panel = () => page.getByRole("complementary", { name: "Script" });
const write = (code: string) => panel().getByLabel("Script").fill(code);
const press = (name: string) => panel().getByRole("button", { name, exact: true }).click();

it("tries a script, and then runs it", async () => {
	await newSheet();
	await type("3\n4\n");
	await page.getByRole("button", { name: "Script", exact: true }).click();
	await write(`const numbers = book.range("A1:A2").values.flat();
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

	await write('book.range("B1").value = 1;\nbook.range("nonsense");');
	await press("Run");
	await panel().getByRole("alert").getByText("Line 2").waitFor();
	await expectCell("B1", "7");
	await shot("81-script-failed");
});
