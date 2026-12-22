import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	CLOSE,
	decodeSnapshot,
	type Op,
	Replica,
	type ServerMessage,
	Workbook,
} from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../packages/sheet-core/src/testing";
import { SETUP_CODE, startTestServer, type TestServer } from "./testing";

// Talks to the Worker over HTTP and WebSockets like a browser would.

let server: TestServer;

class Person {
	cookie = "";
	constructor(readonly name = "guest") {}
	get email(): string {
		return `${this.name}@example.com`;
	}
	async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
		const response = await fetch(server.origin + path, {
			method,
			headers: { cookie: this.cookie, ...headers },
			...(body === undefined
				? {}
				: { body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body) }),
		});
		const cookie = response.headers.get("set-cookie");
		if (cookie) this.cookie = cookie.split(";")[0] ?? "";
		return response;
	}
	async json(method: string, path: string, body?: unknown): Promise<any> {
		const response = await this.call(method, path, body);
		if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
		return response.json();
	}
	async create(title = "Untitled", contents?: Uint8Array): Promise<string> {
		return (await this.json("POST", `/api/documents?title=${title}`, contents)).id;
	}
	static async join(name: string): Promise<Person> {
		const person = new Person(name);
		const { token } = await admin.json("POST", "/api/invites");
		await person.json("POST", "/api/signup", { ...person.signUp, invite: token });
		return person;
	}
	get signUp() {
		return { email: this.email, name: this.name, password: "long enough pw" };
	}
}
const admin = new Person("admin");

beforeAll(async () => {
	[server] = await Promise.all([startTestServer(), initTestEngine()]);
}, 90_000);
afterAll(() => server.dispose());

const until = async (condition: () => boolean, label: string) => {
	const deadline = Date.now() + 10_000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await Bun.sleep(5);
	}
};

async function open(person: Person, id: string, hello?: number) {
	const response = await person.call("GET", `/api/documents/${id}/snapshot`);
	if (!response.ok) throw new Error(`Snapshot: ${response.status}`);
	const snapshot = decodeSnapshot(await response.arrayBuffer());
	const socket = new WebSocket(`${server.origin.replace("http", "ws")}/api/documents/${id}/live`, {
		headers: { cookie: person.cookie },
	} as unknown as string[]);
	const replica = new Replica(snapshot, snapshot.revision, {
		send: (submission) => socket.send(JSON.stringify({ t: "submit", ...submission })),
		changed: () => {},
	});
	const state = {
		replica,
		socket,
		loadedAt: snapshot.revision,
		role: "",
		ready: false,
		rejected: [] as string[],
		peers: new Map<string, string>(),
		closed: 0,
	};
	socket.onopen = () =>
		socket.send(JSON.stringify({ t: "hello", since: hello ?? snapshot.revision }));
	socket.onclose = (event) => {
		state.closed = event.code || 1;
	};
	socket.onmessage = (event) => {
		const message: ServerMessage = JSON.parse(String(event.data));
		if (message.t === "welcome") {
			state.role = message.role;
			for (const peer of message.peers) state.peers.set(peer.id, peer.name);
		} else if (message.t === "ready") {
			replica.reconnected();
			state.ready = true;
		} else if (message.t === "commit") replica.receive(message.commit);
		else if (message.t === "rejected") {
			state.rejected.push(message.message);
			replica.reject(message.id);
		} else if (message.t === "peer") state.peers.set(message.peer.id, message.peer.name);
		else if (message.t === "left") state.peers.delete(message.id);
	};
	await until(() => state.ready || state.closed > 0, "the document to open");
	return state;
}

const type = (row: number, col: number, text: string): Op => ({
	t: "input",
	sheet: 1,
	cells: [[row, col, text]],
});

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

describe("documents", () => {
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
		a.replica.edit([type(1, 1, "newer")]);
		await until(() => a.replica.revision === 1, "the edit");
		const copy = await open(admin, (await admin.json("POST", `/api/documents/${id}/copy`)).id);
		expect(copy.replica.view.content(1, 1, 1)).toBe("newer");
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

	it("keeps everything across a restart, and moves commits into R2", async () => {
		const id = await admin.create();
		const a = await open(admin, id);
		a.replica.edit([type(1, 1, "kept"), type(2, 1, '=A1&"!"')]);
		await until(() => a.replica.revision === 1, "the edit");
		await server.restart();
		const b = await open(admin, id);
		expect(b.replica.view.displayText(1, 2, 1)).toBe("kept!");
		expect(b.loadedAt).toBe(0);

		// A checkpoint follows within 30 seconds. By then the Room has also been idle
		// long enough to hibernate, so this edit wakes it up with the socket still open.
		await Bun.sleep(33_000);
		b.replica.edit([type(3, 1, "awake")]);
		await until(() => b.replica.revision === 2, "an edit after hibernation");
		const c = await open(admin, id);
		expect(c.loadedAt).toBe(1);
		expect([1, 2, 3].map((row) => c.replica.view.displayText(1, row, 1))).toEqual([
			"kept",
			"kept!",
			"awake",
		]);
	}, 90_000);
});
