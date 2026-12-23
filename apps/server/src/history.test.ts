import { describe, expect, it } from "bun:test";
import { CLOSE, decodeSnapshot, type Op, Workbook } from "@peculiarnewbie/sheet-core";
import { admin, open, Person, setup, type, until } from "./testing";
import { type CommitInfo, groupVersions } from "./versions";

setup({ account: true });

const message = (id: string, text: string) => ({ id, author: { name: "?" }, at: 0, text });
const load = async (person: Person, id: string, revision: number) => {
	const response = await person.call("GET", `/api/documents/${id}/versions/${revision}`);
	expect(response.status).toBe(200);
	const snapshot = decodeSnapshot(await response.arrayBuffer());
	expect(snapshot.revision).toBe(revision);
	return Workbook.load(snapshot);
};

describe("versions", () => {
	it("group edits that belong together", () => {
		const minute = 60_000;
		const edit = (revision: number, at: number, userId: string | null = "ada"): CommitInfo => ({
			...{ revision, at: at * minute, userId, restored: null, restoredAt: null },
		});
		const commits = [
			edit(6, 200),
			edit(5, 195, null),
			{ ...edit(4, 190), restored: 1, restoredAt: 2 },
			edit(3, 185),
			edit(2, 100),
			edit(1, 95),
		];
		expect(groupVersions(commits, 9).versions).toEqual([
			{ revision: 6, from: 195 * minute, to: 200 * minute, people: ["ada", null] },
			{
				...{ revision: 4, from: 190 * minute, to: 190 * minute, people: ["ada"] },
				restored: { revision: 1, at: 2 },
			},
			{ revision: 3, from: 185 * minute, to: 185 * minute, people: ["ada"] },
			{ revision: 2, from: 95 * minute, to: 100 * minute, people: ["ada"] },
		]);
		const first = groupVersions(commits, 2);
		expect(first.versions.map(({ revision }) => revision)).toEqual([6, 4]);
		const rest = commits.filter(({ revision }) => revision < (first.next ?? 0));
		expect(groupVersions(rest, 2).versions.map(({ revision }) => revision)).toEqual([3, 2]);
		// Somebody typing all day still gets a version for every hour.
		const busy = Array.from({ length: 180 }, (_, index) => edit(180 - index, 180 - index));
		expect(groupVersions(busy, 9).versions.length).toBe(3);
	});

	it("can be listed, opened and brought back", async () => {
		const id = await admin.create();
		await admin.json("PATCH", `/api/documents/${id}`, { linkAccess: "editor" });
		const bob = await Person.join("bob");
		const a = await open(admin, id);
		const b = await open(bob, id);
		a.replica.edit([type(1, 1, "first")]);
		await until(() => b.replica.revision === 1, "the first edit");
		b.replica.edit([type(1, 1, "second"), type(2, 1, "=1+2")]);
		await until(() => a.replica.revision === 2, "the second edit");
		const cell = { row: 1, col: 1 };
		a.replica.edit([
			{ t: "comment", sheet: 1, thread: "kept", cell, message: message("m", "why?") },
			{ t: "insert", sheet: 1, axis: "row", at: 1, count: 1 },
		]);
		await until(() => b.replica.revision === 3, "the comment");

		const list = await admin.json("GET", `/api/documents/${id}/versions`);
		expect(list.next).toBeUndefined();
		expect(list.versions).toMatchObject([
			{ revision: 3, people: ["admin", "bob"] },
			{ revision: 0, people: [] },
		]);
		expect((await load(admin, id, 0)).extent(1)).toEqual({ rows: 0, cols: 0 });
		expect((await load(admin, id, 1)).content(1, 1, 1)).toBe("first");
		expect((await load(bob, id, 2)).displayText(1, 2, 1)).toBe("3");
		for (const wrong of ["4", "-1", "1.5", "x"]) {
			const response = await admin.call("GET", `/api/documents/${id}/versions/${wrong}`);
			expect(response.status).toBe(404);
		}

		// An edit sent while the version comes back must not end up in it.
		const restoring = bob.json("POST", `/api/documents/${id}/versions/1/restore`);
		a.replica.edit([type(9, 9, "lost")]);
		await restoring;
		await until(() => a.closed > 0 && b.closed > 0, "everyone to load it again");
		expect([a.closed, b.closed]).toEqual([CLOSE.restored, CLOSE.restored]);

		const again = await open(admin, id);
		const { view } = again.replica;
		expect(view.content(1, 1, 1)).toBe("first");
		expect(view.content(1, 9, 9)).toBe("");
		expect(view.extras(1).threads).toMatchObject([{ id: "kept", messages: [{ text: "why?" }] }]);
		again.replica.edit([type(1, 2, "new")]);
		await until(() => !again.replica.hasUnsavedChanges, "an edit of the restored version");

		// Whoever was away since before must load it again, too.
		const late = await open(admin, id, 2);
		expect(late.closed).toBe(CLOSE.restored);

		const after = await admin.json("GET", `/api/documents/${id}/versions`);
		const brought = after.versions[1];
		expect(brought).toMatchObject({ people: ["bob"], restored: { revision: 1 } });
		expect(brought.restored.at).toBeGreaterThan(0);
		const newest = await load(admin, id, after.versions[0].revision);
		expect([newest.content(1, 1, 1), newest.content(1, 1, 2)]).toEqual(["first", "new"]);
		// What was replaced is still there to go back to.
		const replaced = await load(admin, id, brought.revision - 1);
		expect(replaced.content(1, 2, 1)).toBe("second");
	});

	it("have the settings, names and rules of their time", async () => {
		const id = await admin.create();
		const a = await open(admin, id);
		const settings = (locale: string): Op => ({ t: "settings", settings: { locale } });
		const name = (formula: string): Op => ({ t: "name", name: "rate", formula });
		const rule = (color: string): Op => ({
			...{ t: "rule", sheet: 1 },
			rule: {
				id: "big",
				areas: [{ row: 1, col: 1, rows: 1, cols: 1 }],
				rule: {
					...{ type: "Formula", formula: "=A1>1", stop_if_true: false },
					format: { fill: { color } },
				},
			},
		});
		a.replica.edit([type(1, 1, "2.5"), settings("de"), name("Sheet1!$A$1"), rule("#ff0000")]);
		await until(() => a.replica.revision === 1, "the first edit");
		a.replica.edit([settings("fr"), name("Sheet1!$B$1"), rule("#00ff00")]);
		await until(() => a.replica.revision === 2, "the second edit");
		await admin.json("POST", `/api/documents/${id}/versions/1/restore`);
		const { view } = (await open(admin, id)).replica;
		expect(view.settings).toEqual({ locale: "de" });
		expect(view.displayText(1, 1, 1)).toBe("2,5");
		expect(view.names()).toMatchObject([{ name: "rate", formula: "Sheet1!$A$1" }]);
		expect(view.color(view.shownStyle(1, 1, 1).fill.color)?.toLowerCase()).toBe("#ff0000");
	});

	it("are only for people who may edit", async () => {
		const id = await admin.create();
		const guest = new Person();
		const paths = ["/versions", "/versions/0"];
		for (const path of paths) {
			expect((await guest.call("GET", `/api/documents/${id}${path}`)).status).toBe(404);
		}
		await admin.json("PATCH", `/api/documents/${id}`, { linkAccess: "viewer" });
		for (const path of paths) {
			expect((await guest.call("GET", `/api/documents/${id}${path}`)).status).toBe(403);
		}
		const restore = await guest.call("POST", `/api/documents/${id}/versions/0/restore`);
		expect(restore.status).toBe(403);
	});
});
