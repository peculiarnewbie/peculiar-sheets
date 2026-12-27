import { afterAll, beforeAll, setDefaultTimeout } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeSnapshot, type Op, Replica, type ServerMessage } from "@peculiarnewbie/sheet-core";
import { initTestEngine } from "../../../packages/sheet-core/src/testing";

const root = join(import.meta.dir, "..");
const showLog = Boolean(process.env.SERVER_LOG);

/** The setup code in .dev.vars.example. */
export const SETUP_CODE = "let-me-in";

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const probe = createServer().listen(0, () => {
			const address = probe.address();
			probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
		});
	});
}

export interface TestServer {
	origin: string;
	/** Stop and start again with the same data, on a new port. */
	restart(): Promise<void>;
	dispose(): Promise<void>;
}

/** Runs the Worker in Cloudflare's own runtime, with empty storage. Set SERVER_LOG=1 for its output. */
export async function startTestServer(): Promise<TestServer> {
	const dataDir = await mkdtemp(join(tmpdir(), "sheets-test-"));
	let running: Bun.Subprocess | undefined;
	async function stop(): Promise<void> {
		if (!running) return;
		// Windows has no signals, and killing cf alone would leave its Worker running.
		if (process.platform === "win32") {
			await Bun.spawn(["taskkill", "/pid", String(running.pid), "/T", "/F"], { stdout: "ignore" })
				.exited;
		} else running.kill("SIGTERM");
		await running.exited;
	}
	const server: TestServer = {
		origin: "",
		async restart() {
			await stop();
			const port = await freePort();
			server.origin = `http://localhost:${port}`;
			running = Bun.spawn(
				[
					// Without the wrapper script in .bin, whose children outlive it on Windows.
					...[
						"node",
						join(root, "node_modules/cf/bin/cf"),
						"dev",
						"--",
						"--port",
						String(port),
						"--inspector-port",
						String(await freePort()),
					],
					...["--persist-to", dataDir, "--env-file", ".dev.vars.example", "--log-level", "error"],
				],
				{
					cwd: root,
					stdin: "ignore",
					stdout: showLog ? "inherit" : "ignore",
					stderr: showLog ? "inherit" : "ignore",
					env: { ...process.env, CLOUDFLARE_SEND_METRICS: "false", WRANGLER_SEND_METRICS: "false" },
				},
			);
			const deadline = Date.now() + 60_000;
			for (;;) {
				const response = await fetch(`${server.origin}/api/me`).catch(() => undefined);
				if (response?.ok) return;
				if (Date.now() > deadline) throw new Error("The server did not start");
				await Bun.sleep(100);
			}
		},
		async dispose() {
			await stop();
			// Windows holds on to files for a moment after their process has ended.
			for (let attempt = 1; ; attempt++) {
				try {
					return await rm(dataDir, { recursive: true, force: true });
				} catch (error) {
					if (attempt === 50) throw error;
					await Bun.sleep(200);
				}
			}
		},
	};
	await server.restart();
	return server;
}

export let server: TestServer;

/** Somebody using the server, with their own cookie. */
export class Person {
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
export const until = async (condition: () => boolean, label: string) => {
	const deadline = Date.now() + 10_000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await Bun.sleep(5);
	}
};

/** Open a document over a WebSocket, as the browser does. */
export async function open(person: Person, id: string, hello?: number) {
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
		/** The names of the scripts, or undefined if this person may not know. */
		scripts: undefined as string[] | undefined,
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
			state.scripts = message.scripts?.map(({ name }) => name);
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
		else if (message.t === "scripts") state.scripts = message.scripts.map(({ name }) => name);
	};
	await until(() => state.ready || state.closed > 0, "the document to open");
	return state;
}

export const type = (row: number, col: number, text: string): Op => ({
	t: "input",
	sheet: 1,
	cells: [[row, col, text]],
});

export const admin = new Person("admin");

/** Give a test file its own empty server. Nobody has an account on it unless `account` is set. */
export function setup({ account = false } = {}): void {
	setDefaultTimeout(30_000); // Generous, for when other suites run next to this one.
	beforeAll(async () => {
		[server] = await Promise.all([startTestServer(), initTestEngine()]);
		if (account)
			await admin.json("POST", "/api/signup", { ...admin.signUp, setupCode: SETUP_CODE });
	}, 90_000);
	afterAll(() => server.dispose(), 30_000);
}
