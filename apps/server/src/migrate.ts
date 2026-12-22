/** Bring a Durable Object's database up to date. Only ever append to `migrations`. */
export function migrate(storage: DurableObjectStorage, migrations: readonly string[]): void {
	const { sql } = storage;
	sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
	const version =
		sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray()[0]?.version ?? 0;
	if (version > migrations.length) {
		throw new Error("This data was written by a newer version of the app");
	}
	if (version === migrations.length) return;
	storage.transactionSync(() => {
		for (const statements of migrations.slice(version)) sql.exec(statements);
		sql.exec("DELETE FROM schema_version");
		sql.exec("INSERT INTO schema_version VALUES (?)", migrations.length);
	});
}
