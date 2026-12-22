import type { Role } from "@peculiarnewbie/sheet-core";
import { migrate } from "./migrate";

export interface User {
	id: string;
	email: string;
	name: string;
	isAdmin: boolean;
}

export type LinkAccess = "none" | "viewer" | "editor";

export interface DocumentRow {
	id: string;
	title: string;
	ownerId: string;
	linkAccess: LinkAccess;
	updatedAt: number;
	trashedAt: number | null;
}

export interface DocumentListing extends Omit<DocumentRow, "ownerId" | "linkAccess"> {
	role: Role;
	ownerName: string;
}

export interface Member {
	userId: string;
	name: string;
	email: string;
	role: Role;
}

const MIGRATIONS = [
	`CREATE TABLE users (
		id TEXT PRIMARY KEY,
		email TEXT NOT NULL UNIQUE COLLATE NOCASE,
		name TEXT NOT NULL,
		password TEXT NOT NULL,
		is_admin INTEGER NOT NULL,
		created_at INTEGER NOT NULL
	) STRICT;
	CREATE TABLE sessions (
		token_hash TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires_at INTEGER NOT NULL
	) STRICT;
	CREATE TABLE invites (
		token_hash TEXT PRIMARY KEY,
		created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires_at INTEGER NOT NULL
	) STRICT;
	CREATE TABLE documents (
		id TEXT PRIMARY KEY,
		title TEXT NOT NULL,
		owner_id TEXT NOT NULL REFERENCES users(id),
		link_access TEXT NOT NULL DEFAULT 'none',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		trashed_at INTEGER
	) STRICT;
	CREATE INDEX documents_owner ON documents(owner_id);
	CREATE TABLE members (
		document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		role TEXT NOT NULL,
		PRIMARY KEY (document_id, user_id)
	) STRICT, WITHOUT ROWID;
	CREATE INDEX members_user ON members(user_id);`,
];

const DOCUMENT = `id, title, owner_id AS ownerId, link_access AS linkAccess,
	updated_at AS updatedAt, trashed_at AS trashedAt`;
const USER = "users.id, users.email, users.name, users.is_admin AS isAdmin";

type UserRow = Omit<User, "isAdmin"> & { isAdmin: number };
const toUser = (row: UserRow | undefined): User | undefined =>
	row ? { id: row.id, email: row.email, name: row.name, isAdmin: row.isAdmin === 1 } : undefined;

/** Accounts, sharing and the list of documents. Every method is synchronous. */
export class Store {
	readonly #storage: DurableObjectStorage;

	constructor(storage: DurableObjectStorage) {
		this.#storage = storage;
		migrate(storage, MIGRATIONS);
	}

	#all<Row>(query: string, ...values: SqlStorageValue[]): Row[] {
		return this.#storage.sql.exec(query, ...values).toArray() as Row[];
	}
	#one<Row>(query: string, ...values: SqlStorageValue[]): Row | undefined {
		return this.#all<Row>(query, ...values)[0];
	}

	/** All of `work` happens, or none of it if it throws. */
	transaction<T>(work: () => T): T {
		return this.#storage.transactionSync(work);
	}

	// ── People ─────────────────────────────────────────────────────────────

	hasUsers(): boolean {
		return this.#one("SELECT 1 FROM users LIMIT 1") !== undefined;
	}

	/** Returns undefined if the address is already registered. */
	createUser(user: User, password: string): User | undefined {
		const added = this.#one(
			`INSERT INTO users (id, email, name, password, is_admin, created_at)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING id`,
			user.id,
			user.email,
			user.name,
			password,
			user.isAdmin ? 1 : 0,
			Date.now(),
		);
		return added ? user : undefined;
	}

	credentials(email: string): { id: string; password: string } | undefined {
		return this.#one("SELECT id, password FROM users WHERE email = ?", email);
	}

	userByEmail(email: string): User | undefined {
		return toUser(this.#one(`SELECT ${USER} FROM users WHERE email = ?`, email));
	}

	names(ids: readonly string[]): Record<string, string> {
		const rows = this.#all<{ id: string; name: string }>(
			"SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))",
			JSON.stringify(ids),
		);
		return Object.fromEntries(rows.map(({ id, name }) => [id, name]));
	}

	createSession(tokenHash: string, userId: string, expiresAt: number): void {
		this.#all("DELETE FROM sessions WHERE expires_at < ?", Date.now());
		this.#all("INSERT INTO sessions VALUES (?, ?, ?)", tokenHash, userId, expiresAt);
	}

	userBySession(tokenHash: string): User | undefined {
		return toUser(
			this.#one(
				`SELECT ${USER} FROM sessions JOIN users ON users.id = sessions.user_id
				WHERE token_hash = ? AND expires_at > ?`,
				tokenHash,
				Date.now(),
			),
		);
	}

	deleteSession(tokenHash: string): void {
		this.#all("DELETE FROM sessions WHERE token_hash = ?", tokenHash);
	}

	createInvite(tokenHash: string, createdBy: string, expiresAt: number): void {
		this.#all("DELETE FROM invites WHERE expires_at < ?", Date.now());
		this.#all("INSERT INTO invites VALUES (?, ?, ?)", tokenHash, createdBy, expiresAt);
	}

	isInviteValid(tokenHash: string): boolean {
		const query = "SELECT 1 FROM invites WHERE token_hash = ? AND expires_at > ?";
		return this.#one(query, tokenHash, Date.now()) !== undefined;
	}

	deleteInvite(tokenHash: string): void {
		this.#all("DELETE FROM invites WHERE token_hash = ?", tokenHash);
	}

	// ── Documents ──────────────────────────────────────────────────────────

	createDocument(id: string, title: string, ownerId: string): void {
		const now = Date.now();
		this.#all(
			`INSERT INTO documents (id, title, owner_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?)`,
			id,
			title,
			ownerId,
			now,
			now,
		);
	}

	document(id: string): DocumentRow | undefined {
		return this.#one(`SELECT ${DOCUMENT} FROM documents WHERE id = ?`, id);
	}

	documentsFor(userId: string): DocumentListing[] {
		return this.#all(
			`SELECT d.id, d.title, d.updated_at AS updatedAt, d.trashed_at AS trashedAt,
				users.name AS ownerName,
				CASE WHEN d.owner_id = ?1 THEN 'owner' ELSE m.role END AS role
			FROM documents d
			JOIN users ON users.id = d.owner_id
			LEFT JOIN members m ON m.document_id = d.id AND m.user_id = ?1
			WHERE d.owner_id = ?1 OR (m.user_id IS NOT NULL AND d.trashed_at IS NULL)
			ORDER BY d.updated_at DESC`,
			userId,
		);
	}

	/** What this person may do with a document; undefined means no access. */
	roleFor(document: DocumentRow, userId: string | undefined): Role | undefined {
		if (userId === document.ownerId) return "owner";
		if (document.trashedAt !== null) return undefined;
		const member = userId
			? this.#one<{ role: Role }>(
					"SELECT role FROM members WHERE document_id = ? AND user_id = ?",
					document.id,
					userId,
				)
			: undefined;
		if (member?.role === "editor" || document.linkAccess === "editor") return "editor";
		return member || document.linkAccess === "viewer" ? "viewer" : undefined;
	}

	renameDocument(id: string, title: string): void {
		this.#all("UPDATE documents SET title = ? WHERE id = ?", title, id);
	}

	touchDocument(id: string): void {
		this.#all("UPDATE documents SET updated_at = ? WHERE id = ?", Date.now(), id);
	}

	setLinkAccess(id: string, access: LinkAccess): void {
		this.#all("UPDATE documents SET link_access = ? WHERE id = ?", access, id);
	}

	setTrashed(id: string, trashed: boolean): void {
		this.#all("UPDATE documents SET trashed_at = ? WHERE id = ?", trashed ? Date.now() : null, id);
	}

	deleteDocument(id: string): void {
		this.#all("DELETE FROM documents WHERE id = ?", id);
	}

	members(documentId: string): Member[] {
		return this.#all(
			`SELECT users.id AS userId, users.name, users.email, 'owner' AS role
			FROM documents JOIN users ON users.id = documents.owner_id WHERE documents.id = ?1
			UNION ALL
			SELECT users.id, users.name, users.email, members.role
			FROM members JOIN users ON users.id = members.user_id WHERE members.document_id = ?1`,
			documentId,
		);
	}

	setMember(documentId: string, userId: string, role: "editor" | "viewer" | null): void {
		if (role === null) {
			this.#all("DELETE FROM members WHERE document_id = ? AND user_id = ?", documentId, userId);
			return;
		}
		this.#all(
			`INSERT INTO members VALUES (?, ?, ?)
			ON CONFLICT (document_id, user_id) DO UPDATE SET role = excluded.role`,
			documentId,
			userId,
			role,
		);
	}
}
