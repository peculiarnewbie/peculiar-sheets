import { describe, expect, it } from "bun:test";
import { CLOSE, OPENING_HEADER, type Rule, Workbook } from "@peculiarnewbie/sheet-core";
import { admin, open, Person, SETUP_CODE, setup, type, until } from "./testing";

// Talks to the Worker over HTTP and WebSockets like a browser would.

setup();

describe("accounts", () => {
	it("gives the first account only to whoever knows the setup code", async () => {
		expect((await admin.json("GET", "/api/me")).needsSetup).toBe(true);
		expect((await admin.call("POST", "/api/signup", admin.signUp)).status).toBe(403);
		const wrong = { ...admin.signUp, setupCode: "guess" };
		expect((await admin.call("POST", "/api/signup", wrong)).status).toBe(403);
		await admin.json("POST", "/api/signup", { ...admin.signUp, setupCode: SETUP_CODE });
		expect(await admin.json("GET", "/api/me")).toMatchObject({
			needsSetup: false,
			user: { isAdmin: true },
		});
		const second = { ...new Person("mallory").signUp, setupCode: SETUP_CODE };
		expect((await new Person().call("POST", "/api/signup", second)).status).toBe(403);
	});

	it("lets an invite be used once, even when two people race for it", async () => {
		const { token } = await admin.json("POST", "/api/invites");
		const racers = [new Person("anna"), new Person("bert")];
		const responses = await Promise.all(
			racers.map((person) =>
				person.call("POST", "/api/signup", { ...person.signUp, invite: token }),
			),
		);
		expect(responses.map(({ status }) => status).sort()).toEqual([200, 403]);
		const winner = racers[responses[0]?.ok ? 0 : 1];
		expect((await winner?.call("POST", "/api/invites"))?.status).toBe(403);
	});

	it("refuses a taken email address without using up the invite", async () => {
		const { token } = await admin.json("POST", "/api/invites");
		const taken = { ...admin.signUp, invite: token };
		expect((await new Person().call("POST", "/api/signup", taken)).status).toBe(409);
		const cleo = new Person("cleo");
		expect((await cleo.call("POST", "/api/signup", { ...cleo.signUp, invite: token })).status).toBe(
			200,
		);
	});

	it("signs in and out, and slows down password guessing", async () => {
		const ada = await Person.join("guessed");
		await ada.json("POST", "/api/logout");
		expect((await ada.call("GET", "/api/documents")).status).toBe(401);
		const login = (password: string) =>
			ada.call("POST", "/api/login", { email: "GUESSED@example.com", password });
		expect((await login("long enough pw")).status).toBe(200);
		expect((await ada.call("GET", "/api/documents")).status).toBe(200);
		const guesses = await Promise.all(Array.from({ length: 11 }, () => login("wrong")));
		expect(guesses.map((response) => response.status)).toContain(429);
	});

	it("refuses writes and sockets from other sites", async () => {
		const evil = { origin: "https://evil.example" };
		expect((await admin.call("POST", "/api/documents", undefined, evil)).status).toBe(403);
		const id = await admin.create();
		// A complete handshake: Cloudflare itself turns away anything less.
		const upgrade = {
			...evil,
			connection: "Upgrade",
			upgrade: "websocket",
			"sec-websocket-version": "13",
			"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
		};
		const path = `/api/documents/${id}/live`;
		expect((await admin.call("GET", path, undefined, upgrade)).status).toBe(403);
	});
});

describe("the app's files", () => {
	it("are kept by browsers, but never a page in place of a missing one", async () => {
		const guest = new Person();
		const page = await guest.call("GET", "/d/some-document");
		expect(page.status).toBe(200);
		expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
		expect(page.headers.get("cache-control")).not.toContain("immutable");
		const [script] = /\/assets\/index-[^"]+\.js/.exec(await page.text()) ?? [];
		const found = await guest.call("GET", script ?? "");
		expect(found.headers.get("content-type")).toContain("javascript");
		expect(found.headers.get("cache-control")).toContain("immutable");
		// As during an update, when the page is already new and the server still old.
		const missing = await guest.call("GET", "/assets/index-newer.js");
		expect(missing.status).toBe(404);
		expect(missing.headers.get("cache-control")).toBe("no-store");
	});
});

describe("documents", () => {
	it("says when a snapshot is all there is, so that it can be shown at once", async () => {
		const id = await admin.create("Plan%20%C3%A9");
		await admin.json("PATCH", `/api/documents/${id}`, { linkAccess: "viewer" });
		const opening = async (person: Person) => {
			const response = await person.call("GET", `/api/documents/${id}/snapshot`);
			const header = response.headers.get(OPENING_HEADER);
			return header && JSON.parse(decodeURIComponent(header));
		};
		expect(await opening(admin)).toEqual({ title: "Plan é", role: "owner" });
		expect(await opening(new Person())).toEqual({ title: "Plan é", role: "viewer" });
		const { replica, socket } = await open(admin, id);
		replica.edit([type(1, 1, "newer")]);
		await until(() => replica.revision === 1, "the edit");
		expect(await opening(admin)).toBeNull();
		socket.close();
	});

	it("hides documents from people without access, and applies roles", async () => {
		const ada = await Person.join("ada-roles");
		const bob = await Person.join("bob-roles");
		const id = await ada.create("Budget");
		const path = `/api/documents/${id}`;
		for (const [method, suffix] of [
			["PATCH", ""],
			["GET", "/snapshot"],
			["POST", "/copy"],
			["GET", "/sharing"],
		] as const) {
			const body = method === "PATCH" ? { title: "x" } : undefined;
			expect((await bob.call(method, path + suffix, body)).status).toBe(404);
		}
		const share = (role: string | null) =>
			ada.json("PUT", `${path}/sharing`, { email: bob.email, role });
		await share("viewer");
		expect((await bob.json("GET", "/api/documents"))[0]).toMatchObject({
			title: "Budget",
			role: "viewer",
		});
		expect((await bob.call("PATCH", path, { title: "x" })).status).toBe(403);
		await share("editor");
		expect((await bob.call("PATCH", path, { title: "Plan" })).status).toBe(200);
		expect((await bob.call("PATCH", path, { linkAccess: "editor" })).status).toBe(403);
		expect((await bob.call("GET", `${path}/sharing`)).status).toBe(403);
		expect((await ada.json("GET", `${path}/sharing`)).members).toHaveLength(2);
		expect((await ada.call("DELETE", path)).status).toBe(400);
		await ada.json("PATCH", path, { trashed: true });
		expect(await bob.json("GET", "/api/documents")).toEqual([]);
		expect((await ada.call("DELETE", path)).status).toBe(200);
		expect(await ada.json("GET", "/api/documents")).toEqual([]);
	});

	it("syncs people, applies access changes, and refuses viewers' edits", async () => {
		const ada = await Person.join("ada-sync");
		const id = await ada.create();
		await ada.json("PATCH", `/api/documents/${id}`, { linkAccess: "viewer" });
		const a = await open(ada, id);
		const b = await open(ada, id);
		const guest = await open(new Person(), id);
		expect([a.role, guest.role]).toEqual(["owner", "viewer"]);
		await until(() => a.peers.size === 2, "presence");

		a.replica.edit([type(1, 1, "2"), type(2, 1, "=A1*21")]);
		b.replica.edit([{ t: "insert", sheet: 1, axis: "row", at: 1, count: 1 }]);
		await until(
			() =>
				[a, b, guest].every(({ replica }) => replica.revision === 2 && !replica.hasUnsavedChanges),
			"both edits",
		);
		const seen = [a, b, guest].map(({ replica }) =>
			[1, 2, 3].map((row) => replica.view.displayText(1, row, 1)).join("|"),
		);
		expect(new Set(seen).size).toBe(1);
		expect(seen[0]).toContain("42");

		guest.replica.edit([type(9, 9, "graffiti")]);
		await until(() => guest.rejected.length === 1, "the refusal");
		expect(guest.replica.view.content(1, 9, 9)).toBe("");

		await ada.json("PATCH", `/api/documents/${id}`, { linkAccess: "none" });
		await until(() => guest.closed === CLOSE.noAccess, "the guest to be disconnected");
		await until(() => a.peers.size === 1, "the guest to leave");
	});

	it("refuses malformed edits without harming the document", async () => {
		const id = await admin.create();
		const a = await open(admin, id);
		a.replica.edit([type(1, 1, "fine")]);
		await until(() => a.replica.revision === 1, "the edit");
		const bad = [
			{ id: "1", base: 0, ops: [{ t: "input", sheet: 1, cells: [[0, 0, "x"]] }] },
			{ id: "2", base: 99, ops: [] },
			{ id: "3", base: -5, ops: "no" },
			{ id: "4", base: 1, ops: [type(1, 1, "half"), { t: "removeSheet", sheet: 1 }] },
			{
				id: "5",
				base: 1,
				ops: [{ t: "paint", sheet: 1, row: 1, col: 1, palette: [{}], grid: [[0]] }],
			},
		];
		for (const submission of bad) a.socket.send(JSON.stringify({ t: "submit", ...submission }));
		await until(() => a.rejected.length === bad.length, "refusals");
		const b = await open(admin, id);
		expect(b.replica.view.content(1, 1, 1)).toBe("fine");
	});

	it("signs comments, and lets only their author or the owner delete them", async () => {
		const ada = await Person.join("ada-comments");
		const bob = await Person.join("bob-comments");
		const id = await ada.create();
		await ada.json("PATCH", `/api/documents/${id}`, { linkAccess: "editor" });
		const [a, b, guest] = await Promise.all([ada, bob, new Person()].map((who) => open(who, id)));
		if (!a || !b || !guest) throw new Error("Not connected");
		const write = (from: typeof a, thread: string): void => {
			const message = { id: thread, author: { id: "x", name: "Forged" }, at: 1, text: "Hello" };
			from.replica.edit([{ t: "comment", sheet: 1, thread, cell: { row: 1, col: 1 }, message }]);
		};
		write(a, "from ada");
		write(b, "from bob");
		write(guest, "from guest");
		const threads = () => a.replica.view.extras(1).threads;
		await until(() => threads().length === 3, "the comments");
		const authors = Object.fromEntries(
			threads().map((thread) => [thread.id, thread.messages[0]?.author.name]),
		);
		expect(authors).toEqual({
			"from ada": "ada-comments",
			"from bob": "bob-comments",
			"from guest": "Guest",
		});
		await until(() => !b.replica.hasUnsavedChanges, "Bob's comment");
		expect(b.replica.view.extras(1).threads).toContainEqual(
			threads().find((thread) => thread.id === "from bob") as never,
		);

		b.replica.edit([{ t: "removeComment", sheet: 1, thread: "from ada" }]);
		guest.replica.edit([{ t: "removeComment", sheet: 1, thread: "from guest" }]);
		await until(() => b.rejected.length + guest.rejected.length === 2, "the refusals");
		b.replica.edit([{ t: "removeComment", sheet: 1, thread: "from bob" }]);
		a.replica.edit([{ t: "removeComment", sheet: 1, thread: "from guest" }]);
		await until(() => b.replica.view.extras(1).threads.length === 1, "the deletions");
	});

	it("asks a copy from the future to load again", async () => {
		const state = await open(admin, await admin.create(), 7);
		expect(state.closed).toBe(CLOSE.reload);
	});

	it("imports, copies with unsaved-to-R2 edits, and refuses damaged contents", async () => {
		const book = Workbook.create("Book");
		book.apply([type(3, 2, "imported")]);
		const id = await admin.create("Import", book.snapshot().bytes);
		const a = await open(admin, id);
		expect(a.replica.view.content(1, 3, 2)).toBe("imported");
		expect(a.replica.view.extent(1)).toEqual({ rows: 3, cols: 2 });
		const filter = { area: { row: 1, col: 1, rows: 3, cols: 2 }, columns: [] };
		const message = { id: "m", author: { name: "?" }, at: 0, text: "secret" };
		const rule: Rule = {
			...{ id: "scale", areas: [{ row: 1, col: 1, rows: 3, cols: 1 }] },
			rule: {
				type: "ColorScale",
				thresholds: [
					{ cfvo: "Min", color: "#ffffff" },
					{ cfvo: "Max", color: "#57bb8a" },
				],
			},
		};
		a.replica.edit([
			type(1, 1, "newer"),
			{ t: "filter", sheet: 1, filter },
			{ t: "rule", sheet: 1, rule },
			{ t: "comment", sheet: 1, thread: "t", cell: { row: 1, col: 1 }, message },
		]);
		await until(() => a.replica.revision === 1, "the edit");
		const copy = await open(admin, (await admin.json("POST", `/api/documents/${id}/copy`)).id);
		expect(copy.replica.view.content(1, 1, 1)).toBe("newer");
		// Filters and rules come along. Comments stay with the people who wrote them.
		const kept = { filter, charts: [], threads: [], rules: [rule] };
		expect(copy.replica.view.extras(1)).toEqual(kept);
		const damaged = await admin.call("POST", "/api/documents", new Uint8Array([1, 2, 3]));
		expect(damaged.status).toBe(400);
	});

	it("stores an edit larger than one database row allows", async () => {
		const id = await admin.create();
		const a = await open(admin, id);
		const text = "x".repeat(49_000);
		const cells = Array.from({ length: 200 }, (_, r): [number, number, string] => [
			r + 1,
			1,
			text + r,
		]);
		expect(a.replica.edit([{ t: "input", sheet: 1, cells }]).isOk()).toBe(true);
		await until(() => a.replica.revision === 1, "the edit");
		const b = await open(admin, id);
		expect(b.replica.view.content(1, 200, 1)).toBe(`${text}199`);
	});
});
