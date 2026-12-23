import { describe, expect, it } from "bun:test";
import { admin, open, Person, setup, type, until } from "./testing";

setup({ account: true });

const run = (person: Person, id: string, code: string, options: object = {}) =>
	person.json("POST", `/api/documents/${id}/scripts`, { code, ...options });

describe("scripts", () => {
	it("edit a sheet that people have open, as one step", async () => {
		const id = await admin.create();
		const { replica } = await open(admin, id);
		replica.edit([type(1, 1, "3"), type(2, 1, "4"), type(3, 1, "=SUM(A1:A2)")]);
		await until(() => !replica.hasUnsavedChanges, "the edit to be saved");
		const outcome = await run(
			admin,
			id,
			`const [[total]] = book.range("A3").values;
			book.range("B1:B2").values = [[total], ["=not a formula"]];
			console.log("The total is", total);
			return { total };`,
		);
		expect(outcome).toMatchObject({
			result: { total: 7 },
			logs: ["The total is 7"],
			changes: { count: 2 },
			revision: 2,
		});
		await until(() => replica.view.displayText(1, 1, 2) === "7", "the script's edit");
		expect(replica.view.displayText(1, 2, 2)).toBe("=not a formula");
	});

	it("can be tried without changing anything", async () => {
		const id = await admin.create();
		const code = 'book.range("A1").value = 1; return book.range("A1").value;';
		const outcome = await run(admin, id, code, { dryRun: true });
		expect(outcome).toMatchObject({
			result: 1,
			changes: { count: 1, cells: [{ cell: "Sheet1!A1", before: "", after: "1" }] },
		});
		expect(outcome.revision).toBeUndefined();
		expect((await open(admin, id)).replica.view.content(1, 1, 1)).toBe("");
	});

	it("say what went wrong, and change nothing then", async () => {
		const id = await admin.create();
		const failing = await run(
			admin,
			id,
			'book.range("A1").value = 1;\nconsole.log("so far");\nnope();',
		);
		expect(failing.error).toContain("nope is not defined");
		expect(failing.logs).toEqual(["so far"]);
		expect(failing.line).toBe(3);
		expect(failing.revision).toBeUndefined();
		expect((await run(admin, id, "return 1 +;")).error).toMatch(/SyntaxError|Unexpected/);
		expect((await open(admin, id)).replica.view.content(1, 1, 1)).toBe("");
	});

	it("can't reach the network, the storage or the environment", async () => {
		const id = await admin.create();
		const outcome = await run(
			admin,
			id,
			`const tried = {};
			tried.network = await fetch("https://example.com").then(() => "reached", (e) => "refused");
			const { env, exports } = await import("cloudflare:workers");
			tried.env = Object.keys(env);
			tried.exports = Object.keys(exports ?? {}).filter((name) => /Room|Directory/.test(name));
			return tried;`,
		);
		expect(outcome.result).toEqual({ network: "refused", env: [], exports: [] });
	});

	it("are for people who may edit", async () => {
		const id = await admin.create();
		const stranger = await Person.join("stranger");
		expect((await stranger.call("POST", `/api/documents/${id}/scripts`, { code: "" })).status).toBe(
			404,
		);
		expect(
			(await new Person().call("POST", `/api/documents/${id}/scripts`, { code: "" })).status,
		).toBe(404);
	});

	it("fit their edit in with what people did meanwhile", async () => {
		const id = await admin.create();
		const { replica } = await open(admin, id);
		replica.edit([type(1, 1, "above"), type(2, 1, "5")]);
		await until(() => !replica.hasUnsavedChanges, "the edit to be saved");
		const running = run(
			admin,
			id,
			`const five = book.range("A2").value;
			await new Promise((resolve) => setTimeout(resolve, 1500));
			book.range("B2").value = five * 2;`,
		);
		await Bun.sleep(700);
		replica.edit([{ t: "insert", sheet: 1, axis: "row", at: 1, count: 1 }]);
		await running;
		await until(() => replica.view.displayText(1, 3, 2) === "10", "the edit in the moved row");
		expect(replica.view.displayText(1, 2, 2)).toBe("");
	});
});
