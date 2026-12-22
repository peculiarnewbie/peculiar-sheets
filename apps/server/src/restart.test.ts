import { expect, it } from "bun:test";
import { decodeSnapshot, type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { admin, open, server, setup, type, until } from "./testing";

// On its own because it waits half a minute for a checkpoint.

setup({ account: true });

const looks: Op[] = [
	{ t: "settings", settings: { locale: "de", timeZone: "Europe/Berlin" } },
	{ t: "hide", sheet: 1, axis: "row", from: 5, to: 6, hidden: true },
	{ t: "name", name: "first", formula: "Sheet1!$A$1" },
	{
		...{ t: "rule", sheet: 1 },
		rule: {
			id: "yellow",
			areas: [{ row: 1, col: 1, rows: 3, cols: 1 }],
			rule: {
				...{ type: "Formula", formula: '=$A1="awake"', stop_if_true: false },
				format: { fill: { color: "#ffcc00" } },
			},
		},
	},
];

it("keeps everything across a restart, and moves commits into R2", async () => {
	const id = await admin.create();
	const a = await open(admin, id);
	a.replica.edit([type(1, 1, "kept"), type(2, 1, '=A1&"!"'), ...looks]);
	await until(() => a.replica.revision === 1, "the edit");
	await server.restart();
	const b = await open(admin, id);
	expect(b.replica.view.displayText(1, 2, 1)).toBe("kept!");
	expect(b.loadedAt).toBe(0);

	// Another document goes back to its beginning, and on from there.
	const other = await admin.create();
	const before = await open(admin, other);
	before.replica.edit([type(1, 1, "replaced")]);
	await until(() => before.replica.revision === 1, "the edit to replace");
	await admin.json("POST", `/api/documents/${other}/versions/0/restore`);
	const after = await open(admin, other);
	after.replica.edit([type(2, 1, "after")]);
	await until(() => after.replica.revision === 3, "an edit after going back");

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
	const { view } = c.replica;
	expect(view.settings).toEqual({ locale: "de", timeZone: "Europe/Berlin" });
	expect([4, 5, 6, 7].map((row) => view.isHidden(1, "row", row))).toEqual([
		false,
		true,
		true,
		false,
	]);
	expect(view.names().map(({ name }) => name)).toEqual(["first"]);
	expect([2, 3].map((row) => view.color(view.shownStyle(1, row, 1).fill.color))).toEqual([
		undefined,
		"#ffcc00",
	]);

	// Checkpoints leave the snapshots alone that no commits lead to.
	expect((await open(admin, other)).loadedAt).toBe(3);
	const contents = await Promise.all(
		[0, 1, 2, 3].map(async (revision) => {
			const response = await admin.call("GET", `/api/documents/${other}/versions/${revision}`);
			const book = Workbook.load(decodeSnapshot(await response.arrayBuffer()));
			return [book.content(1, 1, 1), book.content(1, 2, 1)];
		}),
	);
	expect(contents).toEqual([
		["", ""],
		["replaced", ""],
		["", ""],
		["", "after"],
	]);
}, 90_000);
