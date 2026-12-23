import { WorkerEntrypoint } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { errorMessage, initEngine } from "@peculiarnewbie/sheet-core";
import { type Outcome, run, type Source, type Spreadsheet } from "@peculiarnewbie/sheet-script";
// These two are only there once `scripts.ts` puts the Worker together.
import wasm from "./engine.wasm";

// The inside of the Dynamic Worker that runs a script. It is a sandbox: it holds a copy of
// one document and nothing else, so whatever the script does here stays here. What it hands
// back is checked like an edit from a browser.

const MAX_LOGS = 200;
const MAX_LOG = 2_000;

export interface Report extends Outcome {
	logs: string[];
	/** Where the script failed. */
	line?: number;
}

const logs = new AsyncLocalStorage<string[]>();
const show = (value: unknown) => {
	if (typeof value === "string") return value;
	if (value instanceof Error) return value.message;
	return JSON.stringify(value) ?? String(value);
};
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
	console[level] = (...values: unknown[]) => {
		const held = logs.getStore();
		if (held && held.length < MAX_LOGS) held.push(values.map(show).join(" ").slice(0, MAX_LOG));
	};
}

export default class extends WorkerEntrypoint {
	async run(source: Source): Promise<Report> {
		const held: string[] = [];
		let line: number | undefined;
		const outcome = await logs.run(held, async () => {
			await initEngine(wasm);
			return run(async (book: Spreadsheet) => {
				try {
					const { default: script } = await import("./script.js");
					return await script(book);
				} catch (cause) {
					const found = /script\.js:(\d+)/.exec(cause instanceof Error ? (cause.stack ?? "") : "");
					line = found ? Number(found[1]) : undefined;
					throw new Error(errorMessage(cause));
				}
			}, source);
		});
		return { ...outcome, logs: held, ...(line === undefined ? {} : { line }) };
	}
}
