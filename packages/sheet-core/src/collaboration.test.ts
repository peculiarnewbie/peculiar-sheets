import { beforeAll, describe, expect, it } from "bun:test";
import { Authority, type Commit, type Submission } from "./authority";
import { Replica } from "./client";
import { type Link, type Op, parseOps } from "./ops";
import { describeWorkbook, initTestEngine, shownIn } from "./testing";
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
		const ops = parseOps(sent.ops).unwrap();
		for (const op of ops) {
			if (op.t === "comment" || op.t === "reply") op.message.author = { id: `user ${index}`, name };
		}
		const result = this.authority.submit({ ...sent, ops }, (commit) => this.log.push(commit));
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
const name = "As the server knows them";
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

	const table = (...rows: [string, string][]): Op => ({
		t: "input",
		sheet: S,
		cells: rows.flatMap(([a, b], i): [number, number, string][] => [
			[i + 1, 1, a],
			[i + 1, 2, b],
		]),
	});
	const sort = (...order: number[]): Op => ({
		t: "sort",
		sheet: S,
		area: { row: 1, col: 1, rows: order.length, cols: 2 },
		order,
	});
	const read = (book: Workbook, rows: number) =>
		Array.from({ length: rows }, (_, i) => book.content(S, i + 1, 1) + book.content(S, i + 1, 2));

	it.each([
		["before", 0, 1],
		["after", 1, 0],
	])("keeps an edit with its row when it arrives just %s a sort", (_, first, second) => {
		const net = new Network(2, [table(["c", "3"], ["a", "1"], ["b", "2"])]);
		net.replica(0).edit([type(1, 2, "three")]);
		net.replica(1).edit([sort(1, 2, 0)]);
		net.deliverUp(first);
		net.deliverUp(second);
		net.settle();
		net.expectConverged();
		expect(read(net.replica(0).view, 3)).toEqual(["a1", "b2", "cthree"]);
	});

	it("removes the row that was meant when a sort moved it", () => {
		const net = new Network(2, [table(["c", "3"], ["a", "1"], ["b", "2"])]);
		net.replica(1).edit([sort(1, 2, 0)]);
		net.replica(0).edit([{ t: "remove", sheet: S, axis: "row", at: 1, count: 2 }]);
		net.deliverUp(1);
		net.settle();
		net.expectConverged();
		expect(read(net.replica(0).view, 3)).toEqual(["b2", "", ""]);
	});

	it("sorts around rows that were inserted or removed meanwhile", () => {
		const net = new Network(3, [table(["d", "4"], ["c", "3"], ["a", "1"], ["b", "2"])]);
		net.replica(0).edit([{ t: "insert", sheet: S, axis: "row", at: 2, count: 1 }]);
		net.replica(0).edit([type(2, 1, "new")]);
		net.replica(1).edit([{ t: "remove", sheet: S, axis: "row", at: 3, count: 1 }]);
		net.replica(2).edit([sort(2, 3, 1, 0)]);
		net.deliverUp(0);
		net.deliverUp(1);
		net.settle();
		net.expectConverged();
		expect(read(net.replica(0).view, 4)).toEqual(["new", "b2", "c3", "d4"]);
	});

	it("lets a formula follow a sheet that is renamed meanwhile", () => {
		const net = new Network(2, [{ t: "addSheet" }, type(9, 9, "x")]);
		net.replica(0).edit([type(1, 1, "=Sheet2!A5+1")]);
		net.replica(1).edit([
			{ t: "insert", sheet: 2, axis: "row", at: 1, count: 1 },
			{ t: "input", sheet: 2, cells: [[6, 1, "41"]] },
			{ t: "renameSheet", sheet: 2, name: "S4" },
			{ t: "insert", sheet: 2, axis: "row", at: 1, count: 1 },
		]);
		while (net.client(1).up.length > 0 || net.replica(1).hasUnsavedChanges) {
			net.deliverUp(1);
			net.deliverDown(1);
		}
		net.settle();
		net.expectConverged();
		expect(net.replica(1).view.content(S, 1, 1)).toBe("='S4'!A7+1");
		expect(net.replica(0).view.displayText(S, 1, 1)).toBe("42");
	});

	it("records who really wrote a comment, everywhere", () => {
		const net = new Network(2, [type(1, 1, "x")]);
		const message = { id: "m", author: { name: "Someone else" }, at: 1, text: "Why?" };
		const cell = { row: 1, col: 1 };
		net.replica(0).edit([{ t: "comment", sheet: S, thread: "t", cell, message }]);
		net.replica(1).edit([{ t: "insert", sheet: S, axis: "row", at: 1, count: 1 }]);
		net.deliverUp(1);
		net.settle();
		net.expectConverged();
		expect(net.replica(0).view.extras(S).threads).toEqual([
			{
				id: "t",
				cell: { row: 2, col: 1 },
				resolved: false,
				messages: [{ ...message, author: { id: "user 0", name } }],
			},
		]);
		expect(net.replica(0).canUndo).toBe(false);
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
			const cell = { row: int(12), col: int(6) };
			const id = pick(["x", "y", "z"]);
			const message = { id: String(next()), author: { name: "?" }, at: 0, text: "Hm" };
			switch (int(24)) {
				case 1:
				case 2:
				case 3: {
					const text = pick([
						"7",
						"$5",
						"hi",
						"",
						"12:30",
						"46053.5",
						"'007",
						"=SEQUENCE(3,2)",
						`=A${int(10)}+1`,
						`=A${int(10)}-B${int(10)}`,
						`=SUM(B${int(4)}:C${4 + int(6)})`,
						`=${pick(["Sheet1", "Sheet2", "'S1'", "'T2'"])}!B${int(8)}*2`,
						"=price+cost",
						"https://example.com",
					]);
					if (next() < 0.1) {
						return { t: "input", sheet, cells: [[int(12), int(6), "46053", "d.m.yyyy"]] };
					}
					return { t: "input", sheet, cells: [[int(12), int(6), text]] };
				}
				case 4:
					return { t: "insert", sheet, axis, at: int(size), count: int(2) };
				case 5:
					return { t: "remove", sheet, axis, at: int(size), count: int(2) };
				case 6:
					return next() < 0.5
						? { t: "style", sheet, area, path: "font.b", value: pick(["true", "false"]) }
						: { t: "style", sheet, area, path: "num_fmt", value: pick(["yyyy-mm-dd", "h:mm"]) };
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
				case 12:
				case 13: {
					const rows = 1 + int(5);
					// Not by comparing at random: how often that asks is up to the JavaScript engine.
					const order = Array.from({ length: rows }, (_, i) => ({ i, at: next() }))
						.sort((a, b) => a.at - b.at)
						.map(({ i }) => i);
					return { t: "sort", sheet, area: { ...area, rows }, order };
				}
				case 14: {
					const columns = [{ col: area.col + int(area.cols) - 1, hidden: ["7"] }];
					return { t: "filter", sheet, filter: next() < 0.3 ? null : { area, columns } };
				}
				case 15: {
					if (next() < 0.3) return { t: "removeChart", sheet, id };
					const look = { title: "", stacked: false, header: true, labels: true } as const;
					const size = { dx: int(9), dy: int(9), width: 300, height: 200 };
					return { t: "chart", sheet, chart: { id, kind: "line", area, cell, ...look, ...size } };
				}
				case 16:
					return pick<Op>([
						{ t: "comment", sheet, thread: id, cell, message },
						{ t: "reply", sheet, thread: id, message },
						{ t: "resolve", sheet, thread: id, resolved: true },
						{ t: "moveComment", sheet, thread: id, cell },
						{ t: "removeComment", sheet, thread: id },
					]);
				case 17:
				case 18:
					return { t: "hide", sheet, axis, from: int(size), to: size + 1, hidden: next() < 0.6 };
				case 19: {
					const link = pick<Link | null>([
						null,
						{ type: "External", target: "https://example.org" },
						{ type: "Internal", location: `Sheet1!A${int(12)}` },
						{ type: "Internal", location: `B${int(12)}` },
					]);
					return { t: "link", sheet, cells: [[int(12), int(6), link]] };
				}
				case 20: {
					const names = ["price", "cost", "rate"];
					if (next() < 0.2) return { t: "name", name: pick(names), formula: null };
					const formula = `${pick(["Sheet1", "Sheet2"])}!$A$${int(10)}:$B$${int(12)}`;
					const rename = next() < 0.3 ? { rename: pick(names) } : {};
					return { t: "name", name: pick(names), formula, ...rename };
				}
				case 21:
				case 22: {
					if (next() < 0.2) return { t: "removeRule", sheet, id };
					const format = { fill: { color: "#ff0000" } };
					const formula = pick([`=$A${int(10)}>3`, "=price>1", "=Sheet2!B3=2"]);
					const rule = { type: "Formula", formula, format, stop_if_true: false } as const;
					const areas = next() < 0.5 ? [area] : [area, { ...cell, rows: 2, cols: 1 }];
					const at = next() < 0.3 ? { at: 0 } : {};
					return { t: "rule", sheet, rule: { id, areas, rule }, ...at };
				}
				case 23: {
					const settings = pick([{}, { locale: "de" }, { timeZone: "Asia/Tokyo" }]);
					return { t: "settings", settings };
				}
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
			else if (action < 0.55)
				client.replica.edit([{ t: "renameSheet", sheet: 1 + (int(2) % 2), name: `T${int(9)}` }]);
			else if (action < 0.75) net.deliverUp(index);
			else if (action < 0.96) net.deliverDown(index);
			else if (client.online) net.drop(index);
			else net.resume(index);
		}
		net.settle();
		net.expectConverged();
		let book = Workbook.load(net.authority.workbook.snapshot());
		// However little was calculated after each change, nothing is out of date.
		for (const index of [0, 1, 2]) {
			expect(shownIn(net.replica(index).view)).toEqual(shownIn(book));
		}
		for (let step = 0; step < 10; step++) {
			const op = randomOp();
			// Comments are not for undoing.
			if (/comment|reply|resolve/i.test(op.t)) continue;
			// Formulas that use a name nobody defined take up one that is renamed to it.
			const isDefined = (wanted: string) => book.names().some(({ name }) => name === wanted);
			if (op.t === "name" && op.rename !== undefined && !isDefined(op.rename)) continue;
			const snapshot = book.snapshot();
			const before = describeWorkbook(book);
			try {
				book.apply(book.applyInvertible([op]));
			} catch (cause) {
				// Typing under a merged cell, or merging across one, is refused.
				expect(String(cause)).toMatch(/merge/);
				book = Workbook.load(snapshot);
			}
			expect(describeWorkbook(book), JSON.stringify(op)).toEqual(before);
		}
		if (process.env.FUZZ_STATS)
			console.log(`seed ${seed}: ${net.log.length} commits, ${net.rejected} refused`);
	});
});
