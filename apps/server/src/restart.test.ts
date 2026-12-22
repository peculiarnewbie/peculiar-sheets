import { expect, it } from "bun:test";
import { admin, open, server, setup, type, until } from "./testing";

// On its own because it waits half a minute for a checkpoint.

setup({ account: true });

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
