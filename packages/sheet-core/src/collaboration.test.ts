import { beforeAll, describe, expect, it } from "bun:test";
import { Authority, type Commit, type Submission } from "./authority";
import { Replica } from "./client";
import type { Op } from "./ops";
import { describeWorkbook, initTestEngine } from "./testing";
import { Workbook } from "./workbook";

beforeAll(initTestEngine);

/** A server and its clients joined by queues, so a test controls delivery order. */
class Network {
	readonly log: Commit[] = [];
	readonly authority: Authority;
	readonly clients: { replica: Replica; up: Submission[]; seen: number; online: boolean }[] = [];
	rejected = 0;

	constructor(count: number, seed: Op[]) {
		const book = Workbook.create("t");
		book.apply(seed);
		const snapshot = book.snapshot();
		this.authority = new Authority(snapshot, 0, (revision) => this.log.slice(revision));
		for (let index = 0; index < count; index++) {
			const up: Submission[] = [];
			const replica = new Replica(snapshot, 0, { send: (s) => up.push(s), changed: () => {} });
			this.clients.push({ replica, up, seen: 0, online: true });
		}
	}
	client(index: number) {
		const client = this.clients[index];
		if (!client) throw new Error("No such client");
		return client;
	}
	replica(index: number): Replica {
		return this.client(index).replica;
	}
	deliverUp(index: number): void {
		const submission = this.client(index).up.shift();
		if (!submission) return;
		// Submissions cross a JSON boundary in production.
		const sent: Submission = JSON.parse(JSON.stringify(submission));
		if (this.log.some((commit) => commit.id === sent.id)) return;
		const result = this.authority.submit(sent, (commit) => this.log.push(commit));
		if (result.isErr()) {
			this.rejected += 1;
			this.replica(index).reject(sent.id);
		}
	}
	deliverDown(index: number): void {
		const client = this.client(index);
		const commit = this.log[client.seen];
		if (!commit || !client.online) return;
		client.seen += 1;
		client.replica.receive(commit);
	}
	drop(index: number): void {
		const client = this.client(index);
		client.online = false;
		client.up.length = 0;
		client.replica.disconnected();
	}
	resume(index: number): void {
		const client = this.client(index);
		client.online = true;
		while (client.seen < this.log.length) this.deliverDown(index);
		client.replica.reconnected();
	}
	settle(): void {
		this.clients.forEach((client, index) => {
			if (!client.online) this.resume(index);
		});
		for (let pass = 0; pass < 200; pass++) {
			this.clients.forEach((_, index) => {
				this.deliverUp(index);
				while (this.client(index).seen < this.log.length) this.deliverDown(index);
			});
			if (this.clients.every((client) => !client.replica.hasUnsavedChanges)) break;
		}
		this.clients.forEach((client, index) => {
			while (client.seen < this.log.length) this.deliverDown(index);
		});
	}
	expectConverged(): void {
		const expected = describeWorkbook(this.authority.workbook);
		for (const { replica } of this.clients) {
			expect(replica.hasUnsavedChanges).toBe(false);
			expect(describeWorkbook(replica.view)).toEqual(expected);
		}
	}
}

const S = 1;
const type = (row: number, col: number, text: string): Op => ({
	t: "input",
	sheet: S,
	cells: [[row, col, text]],
});

describe("collaboration", () => {
	it("moves a concurrent edit along with its row, and its formula's references", () => {
		const net = new Network(2, [type(5, 1, "10")]);
		net.replica(0).edit([{ t: "insert", sheet: S, axis: "row", at: 1, count: 2 }]);
		net.replica(1).edit([type(6, 1, "=A5*2")]);
		net.deliverUp(0);
		net.settle();
		net.expectConverged();
		expect(net.replica(1).view.content(S, 8, 1)).toBe("=A7*2");
		expect(net.replica(1).view.displayText(S, 8, 1)).toBe("20");
	});

	it("never deletes rows a colleague inserted inside the deleted range", () => {
		const net = new Network(2, [
			type(1, 1, "a"),
			type(2, 1, "b"),
			type(3, 1, "c"),
			type(4, 1, "d"),
		]);
		net
			.replica(0)
			.edit([{ t: "insert", sheet: S, axis: "row", at: 3, count: 1 }, type(3, 1, "keep me")]);
		net.replica(1).edit([{ t: "remove", sheet: S, axis: "row", at: 2, count: 2 }]);
		net.deliverUp(0);
		net.settle();
		net.expectConverged();
		const column = [1, 2, 3].map((row) => net.replica(0).view.content(S, row, 1));
		expect(column).toEqual(["a", "keep me", "d"]);
	});

	it("undoes only your own edits, at their current position", () => {
		const net = new Network(2, [type(1, 1, "original")]);
		net.replica(0).edit([type(1, 1, "mine")]);
		net.settle();
		net
			.replica(1)
			.edit([{ t: "insert", sheet: S, axis: "row", at: 1, count: 1 }, type(1, 1, "theirs")]);
		net.settle();
		net.replica(0).undo();
		net.settle();
		net.expectConverged();
		expect(net.replica(0).view.content(S, 1, 1)).toBe("theirs");
		expect(net.replica(0).view.content(S, 2, 1)).toBe("original");
		net.replica(0).redo();
		net.settle();
		expect(net.replica(1).view.content(S, 2, 1)).toBe("mine");
	});

	it("keeps offline edits and does not repeat one the server already had", () => {
		const net = new Network(2, []);
		net.replica(0).edit([type(1, 1, "arrived")]);
		net.deliverUp(0);
		net.drop(0);
		net.replica(0).edit([type(2, 1, "offline")]);
		net.replica(1).edit([type(1, 2, "meanwhile")]);
		net.deliverUp(1);
		net.settle();
		net.expectConverged();
		expect(net.log.length).toBe(3);
		expect(net.replica(1).view.content(S, 2, 1)).toBe("offline");
	});

	it("restores the document when an edit fails half way", () => {
		const net = new Network(1, [type(1, 1, "safe")]);
		const before = describeWorkbook(net.replica(0).view);
		const result = net
			.replica(0)
			.edit([type(1, 1, "x"), type(1, 1, "y"), { t: "removeSheet", sheet: 99 }]);
		expect(result.isErr()).toBe(true);
		expect(describeWorkbook(net.replica(0).view)).toEqual(before);
	});
});

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

describe("convergence under random interleaving", () => {
	// FUZZ_SEEDS and FUZZ_FROM widen or shard the search, e.g. FUZZ_SEEDS=500.
	const from = Number(process.env.FUZZ_FROM ?? 1);
	const seeds = Array.from({ length: Number(process.env.FUZZ_SEEDS ?? 25) }, (_, i) => from + i);
	it.each(seeds)("seed %d", (seed) => {
		const next = random(seed);
		const int = (max: number) => 1 + Math.floor(next() * max);
		const pick = <T>(items: readonly T[]): T => {
			const item = items[Math.floor(next() * items.length)];
			if (item === undefined) throw new Error("Nothing to pick");
			return item;
		};
		const net = new Network(3, [
			type(1, 1, "1"),
			type(2, 1, "2"),
			type(8, 3, "=SUM(A1:A6)"),
			{ t: "addSheet" },
			{ t: "input", sheet: 2, cells: [[1, 1, "=Sheet1!A2+Sheet1!C8"]] },
		]);
		const randomOp = (): Op => {
			const sheet = next() < 0.8 || !net.replica(0).view.sheetName(2) ? 1 : 2;
			const axis = pick(["row", "col"] as const);
			const size = axis === "row" ? 12 : 6;
			const area = { row: int(10), col: int(5), rows: int(3), cols: int(3) };
			switch (int(12)) {
				case 1:
				case 2:
				case 3: {
					const text = pick([
						"7",
						"$5",
						"hi",
						"",
						`=A${int(10)}+1`,
						`=SUM(B${int(4)}:C${4 + int(6)})`,
					]);
					return { t: "input", sheet, cells: [[int(12), int(6), text]] };
				}
				case 4:
					return { t: "insert", sheet, axis, at: int(size), count: int(2) };
				case 5:
					return { t: "remove", sheet, axis, at: int(size), count: int(2) };
				case 6:
					return { t: "style", sheet, area, path: "font.b", value: pick(["true", "false"]) };
				case 7:
					return {
						t: "border",
						sheet,
						area,
						kind: pick(["All", "Outer", "None"]),
						color: "#000000",
					};
				case 8:
					return { t: "size", sheet, axis, from: int(size), to: size + 1, px: 20 + int(100) };
				case 9:
					return { t: "freeze", sheet, axis, count: int(3) - 1 };
				case 10:
					return { t: "merge", sheet, area };
				case 11:
					return { t: "unmerge", sheet, area };
				default:
					return { t: "style", sheet, area, path: "fill.color", value: "#00ff00" };
			}
		};
		for (let step = 0; step < 60; step++) {
			const index = Math.floor(next() * 3);
			const client = net.client(index);
			const action = next();
			if (action < 0.4) client.replica.edit([randomOp()]);
			else if (action < 0.48) client.replica.undo();
			else if (action < 0.52) client.replica.redo();
			else if (action < 0.54)
				client.replica.request([
					pick<Op>([
						{ t: "addSheet" },
						{ t: "removeSheet", sheet: 2 },
						{ t: "renameSheet", sheet: 1, name: `S${int(9)}` },
					]),
				]);
			else if (action < 0.75) net.deliverUp(index);
			else if (action < 0.96) net.deliverDown(index);
			else if (client.online) net.drop(index);
			else net.resume(index);
		}
		net.settle();
		net.expectConverged();
		if (process.env.FUZZ_STATS)
			console.log(`seed ${seed}: ${net.log.length} commits, ${net.rejected} refused`);
	});
});
