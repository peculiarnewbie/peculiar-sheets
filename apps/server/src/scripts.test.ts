import { describe, expect, it } from "bun:test";
import { admin, open, Person, setup, type, until } from "./testing";

setup({ account: true });

const run = (person: Person, id: string, code: string, options: object = {}) =>
	person.json("POST", `/api/documents/${id}/run`, { code, ...options });

describe("running scripts", () => {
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
		expect((await stranger.call("POST", `/api/documents/${id}/run`, { code: "" })).status).toBe(
			404,
		);
		expect((await new Person().call("POST", `/api/documents/${id}/run`, { code: "" })).status).toBe(
			404,
		);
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

describe("saved scripts", () => {
	const path = (id: string, script = "") => `/api/documents/${id}/scripts${script && `/${script}`}`;
	const save = (person: Person, id: string, script: string, body: object) =>
		person.call("PUT", path(id, script), body);

	it("stay with the document, and are told to everyone who may edit", async () => {
		const id = await admin.create();
		await admin.json("PATCH", `/api/documents/${id}`, { linkAccess: "viewer" });
		const [mine, guest] = await Promise.all([open(admin, id), open(new Person(), id)]);
		expect(mine.scripts).toEqual([]);
		const first = { name: " Totals ", code: "return 1", version: 0 };
		expect(await (await save(admin, id, "totals", first)).json()).toEqual({ version: 1 });
		await until(() => mine.scripts?.[0] === "Totals", "the new script");
		expect(await admin.json("GET", path(id, "totals"))).toEqual({
			...{ name: "Totals", code: "return 1", version: 1 },
		});
		expect(await admin.json("GET", path(id))).toMatchObject([
			{ id: "totals", name: "Totals", version: 1 },
		]);
		expect((await open(admin, id)).scripts).toEqual(["Totals"]);

		// Somebody who can only look doesn't learn that there are scripts.
		expect((await new Person().call("GET", path(id))).status).toBe(403);
		expect((await new Person().call("GET", path(id, "totals"))).status).toBe(403);
		expect((await save(new Person(), id, "totals", { ...first, version: 1 })).status).toBe(403);
		expect((await new Person().call("DELETE", path(id, "totals"))).status).toBe(403);
		expect(guest.scripts).toBeUndefined();
		expect((await open(new Person(), id)).scripts).toBeUndefined();
	});

	it("don't lose what somebody else wrote", async () => {
		const id = await admin.create();
		const script = (code: string, version: number) =>
			save(admin, id, "s", { name: "S", code, version });
		expect((await script("first", 0)).status).toBe(200);
		expect((await script("ada's", 1)).status).toBe(200);
		expect((await script("bob's", 1)).status).toBe(409);
		expect((await script("new, too", 0)).status).toBe(409);
		// The answer to a save can get lost, and then it is sent again.
		expect(await (await script("ada's", 1)).json()).toEqual({ version: 2 });
		expect(await admin.json("GET", path(id, "s"))).toMatchObject({ code: "ada's", version: 2 });
	});

	it("can be deleted, and brought back", async () => {
		const id = await admin.create();
		await save(admin, id, "s", { name: "S", code: "kept", version: 0 });
		const removed = await admin.json("DELETE", path(id, "s"));
		expect(removed).toEqual({ name: "S", code: "kept", version: 1 });
		expect(await admin.json("GET", path(id))).toEqual([]);
		expect((await admin.call("GET", path(id, "s"))).status).toBe(404);
		expect((await admin.call("DELETE", path(id, "s"))).status).toBe(404);
		expect((await save(admin, id, "s", removed)).status).toBe(200);
		expect(await admin.json("GET", path(id, "s"))).toMatchObject({ code: "kept", version: 2 });
	});

	it("are refused when malformed, too long or too many", async () => {
		const id = await admin.create();
		const script = { name: "S", code: "", version: 0 };
		const statuses = await Promise.all([
			save(admin, id, "s", { ...script, version: -1 }),
			save(admin, id, "s", { name: "S", version: 0 }),
			save(admin, id, "s", { ...script, code: "x".repeat(500_001) }),
			save(admin, id, "not%20an%20id", script),
		]);
		expect(statuses.map(({ status }) => status)).toEqual([400, 400, 400, 400]);
		// As much text as fits, in the characters that take the most room.
		const long = { ...script, code: "語".repeat(500_000) };
		expect((await save(admin, id, "s0", long)).status).toBe(200);
		for (let n = 1; n < 100; n++) await save(admin, id, `s${n}`, script);
		expect((await save(admin, id, "s100", script)).status).toBe(400);
		expect((await save(admin, id, "s0", { ...script, version: 1 })).status).toBe(200);
	});

	it("come along with a copy, unless the original can only be looked at", async () => {
		const id = await admin.create("Plan");
		await admin.json("PATCH", `/api/documents/${id}`, { linkAccess: "viewer" });
		await save(admin, id, "s", { name: "S", code: "return 1", version: 0 });
		const copy = async (person: Person) =>
			(await person.json("POST", `/api/documents/${id}/copy`)).id as string;
		const mine = await copy(admin);
		const [script] = await admin.json("GET", path(mine));
		expect(await admin.json("GET", path(mine, script.id))).toMatchObject({
			...{ name: "S", code: "return 1" },
		});
		const viewer = await Person.join("copier");
		expect(await viewer.json("GET", path(await copy(viewer)))).toEqual([]);
	});

	it("aren't undone with the contents of the document", async () => {
		const id = await admin.create();
		const { replica } = await open(admin, id);
		replica.edit([type(1, 1, "edit")]);
		await until(() => !replica.hasUnsavedChanges, "the edit to be saved");
		await save(admin, id, "s", { name: "S", code: "return 1", version: 0 });
		await admin.json("POST", `/api/documents/${id}/versions/0/restore`);
		expect((await open(admin, id)).scripts).toEqual(["S"]);
	});
});
