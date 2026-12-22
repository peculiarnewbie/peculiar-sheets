import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
					join(root, "node_modules/.bin/cf"),
					...["dev", "--", "--port", String(port), "--inspector-port", String(await freePort())],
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
			await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		},
	};
	await server.restart();
	return server;
}
