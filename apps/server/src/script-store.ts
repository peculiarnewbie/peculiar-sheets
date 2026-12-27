import type { Script, ScriptInfo } from "@peculiarnewbie/sheet-core";

const MAX_SCRIPTS = 100;

/**
 * The scripts of one document, in its Room's database. They are not part of its contents:
 * those go to everyone who may look, and undoing or restoring them must not touch a script.
 */
export class ScriptStore {
	constructor(private readonly sql: SqlStorage) {}

	list(): ScriptInfo[] {
		return this.sql
			.exec<{ id: string; name: string; version: number; editedAt: number }>(
				"SELECT id, name, version, edited_at AS editedAt FROM scripts ORDER BY id",
			)
			.toArray();
	}

	read(id: string): Script | undefined {
		return this.sql
			.exec<{ name: string; code: string; version: number }>(
				"SELECT name, code, version FROM scripts WHERE id = ?",
				id,
			)
			.toArray()[0];
	}

	/**
	 * `script.version` is the one that this was made from, 0 for a new script. A script that
	 * somebody deleted meanwhile comes back: whoever still writes it wants to keep it.
	 */
	save(
		id: string,
		{ name, code, version }: Script,
		userId: string | undefined,
	): { version: number } | { refused: "changed" | "full" } {
		const known = this.read(id);
		// Sent again, because the first answer got lost.
		if (known?.name === name && known.code === code) return { version: known.version };
		if (known && known.version !== version) return { refused: "changed" };
		if (!known && this.#count() >= MAX_SCRIPTS) return { refused: "full" };
		this.sql.exec(
			"INSERT OR REPLACE INTO scripts VALUES (?, ?, ?, ?, ?, ?)",
			...[id, name, version + 1, userId ?? null, Date.now(), code],
		);
		return { version: version + 1 };
	}

	/** What was deleted, so that it can be brought back. */
	remove(id: string): Script | undefined {
		const known = this.read(id);
		if (known) this.sql.exec("DELETE FROM scripts WHERE id = ?", id);
		return known;
	}

	#count(): number {
		return this.sql.exec<{ count: number }>("SELECT count(*) AS count FROM scripts").one().count;
	}
}
