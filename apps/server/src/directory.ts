import { DurableObject, exports } from "cloudflare:workers";
import type { Role } from "@peculiarnewbie/sheet-core";
import { Result, type Result as ResultType } from "better-result";
import { Auth } from "./auth";
import { ApiError, badRequest, forbidden, notFound } from "./errors";
import { body, field, json, type Reply, respond, titleFrom } from "./http";
import { type DocumentRow, type LinkAccess, Store, type User } from "./store";

const LINK_ACCESS: readonly LinkAccess[] = ["none", "viewer", "editor"];
const ANYONE: readonly Role[] = ["owner", "editor", "viewer"];

/**
 * The one object that knows who has an account and who may open what. Editing
 * never passes through it: once someone is connected, only their document's
 * Room is involved.
 */
export class Directory extends DurableObject<Env> {
	readonly #store: Store;
	readonly #auth: Auth;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.#store = new Store(ctx.storage);
		this.#auth = new Auth(this.#store, { signups: env.SIGNUPS, setupCode: env.SETUP_CODE });
	}

	// ── For the Worker and Rooms ───────────────────────────────────────────

	user(cookies: string | null): User | undefined {
		return this.#auth.user(cookies);
	}

	/** Undefined both when a document is missing and when this person has no access to it. */
	access(id: string, userId: string | undefined): { title: string; role: Role } | undefined {
		const document = this.#store.document(id);
		const role = document && this.#store.roleFor(document, userId);
		return document && role ? { title: document.title, role } : undefined;
	}

	/** What the people with these ids are called. */
	names(ids: readonly string[]): Record<string, string> {
		return this.#store.names(ids);
	}

	addDocument(id: string, title: string, ownerId: string): void {
		this.#store.createDocument(id, title, ownerId);
	}

	touch(id: string): void {
		this.#store.touchDocument(id);
	}

	// ── HTTP ───────────────────────────────────────────────────────────────

	override fetch(request: Request): Promise<Response> {
		return respond(() => this.#route(request));
	}

	#route(request: Request): Reply | Promise<Reply> {
		const [, , resource, id, action] = new URL(request.url).pathname.split("/");
		const cookies = request.headers.get("cookie");
		const endpoint = `${request.method} ${resource}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;
		switch (endpoint) {
			case "GET me":
				return Result.ok({
					user: this.#auth.user(cookies) ?? null,
					needsSetup: !this.#store.hasUsers(),
					signups: this.env.SIGNUPS,
				});
			case "POST signup":
				return this.#signUp(request);
			case "POST login":
				return this.#signIn(request);
			case "POST logout":
				return Result.ok(
					json({ ok: true }, { headers: { "set-cookie": this.#auth.signOut(request) } }),
				);
			case "POST invites":
				return this.#auth
					.requireUser(cookies)
					.andThen((user) =>
						user.isAdmin
							? Result.ok({ token: this.#auth.createInvite(user) })
							: Result.err(forbidden()),
					);
			case "GET documents":
				return this.#auth.requireUser(cookies).map((user) => this.#store.documentsFor(user.id));
			case "GET documents/:id":
				return this.#open(request, id, ANYONE).map(({ document, role }) => ({
					title: document.title,
					role,
				}));
			case "PATCH documents/:id":
				return this.#change(request, id);
			case "DELETE documents/:id":
				return this.#delete(request, id);
			case "GET documents/:id/sharing":
				return this.#open(request, id, ["owner"]).map(({ document }) => ({
					linkAccess: document.linkAccess,
					members: this.#store.members(document.id),
				}));
			case "PUT documents/:id/sharing":
				return this.#share(request, id);
			default:
				return Result.err(notFound());
		}
	}

	#open(
		request: Request,
		id: string | undefined,
		allowed: readonly Role[],
	): ResultType<{ document: DocumentRow; role: Role }, ApiError> {
		const document = this.#store.document(id ?? "");
		const user = this.#auth.user(request.headers.get("cookie"));
		const role = document && this.#store.roleFor(document, user?.id);
		// Someone without access must not learn that a document exists.
		if (!document || !role) return Result.err(notFound());
		return allowed.includes(role) ? Result.ok({ document, role }) : Result.err(forbidden());
	}

	#signUp(request: Request): Promise<Reply> {
		const auth = this.#auth;
		return Result.gen(async function* () {
			const input = yield* Result.await(body(request));
			const { user, cookie } = yield* Result.await(
				auth.signUp(request, {
					email: yield* field(input, "email"),
					name: yield* field(input, "name"),
					password: yield* field(input, "password"),
					...(typeof input.invite === "string" ? { invite: input.invite } : {}),
					...(typeof input.setupCode === "string" ? { setupCode: input.setupCode } : {}),
				}),
			);
			return Result.ok(json({ user }, { headers: { "set-cookie": cookie } }));
		});
	}

	#signIn(request: Request): Promise<Reply> {
		const auth = this.#auth;
		return Result.gen(async function* () {
			const input = yield* Result.await(body(request));
			const { cookie } = yield* Result.await(
				auth.signIn(request, {
					email: yield* field(input, "email"),
					password: yield* field(input, "password"),
				}),
			);
			return Result.ok(json({ ok: true }, { headers: { "set-cookie": cookie } }));
		});
	}

	async #change(request: Request, id: string | undefined): Promise<Reply> {
		const parsed = await body(request);
		if (parsed.isErr()) return parsed;
		const input = parsed.value;
		const ownerOnly = "linkAccess" in input || "trashed" in input;
		const opened = this.#open(request, id, ownerOnly ? ["owner"] : ["owner", "editor"]);
		if (opened.isErr()) return opened;
		const { document } = opened.value;
		const linkAccess = LINK_ACCESS.find((value) => value === input.linkAccess);
		if ("linkAccess" in input && !linkAccess) return Result.err(badRequest("Unknown link access."));

		const room = exports.Room.getByName(document.id);
		if (linkAccess) this.#store.setLinkAccess(document.id, linkAccess);
		if ("trashed" in input) this.#store.setTrashed(document.id, input.trashed === true);
		if (ownerOnly) await room.accessChanged();
		if ("title" in input) {
			const title = titleFrom(input.title);
			this.#store.renameDocument(document.id, title);
			await room.titleChanged(title);
		}
		return Result.ok({ ok: true });
	}

	async #delete(request: Request, id: string | undefined): Promise<Reply> {
		const opened = this.#open(request, id, ["owner"]);
		if (opened.isErr()) return opened;
		const { document } = opened.value;
		if (document.trashedAt === null) {
			return Result.err(badRequest("Move the document to the trash first."));
		}
		// Contents first: if that fails, the document stays in the trash to try again.
		await exports.Room.getByName(document.id).destroy();
		this.#store.deleteDocument(document.id);
		return Result.ok({ ok: true });
	}

	async #share(request: Request, id: string | undefined): Promise<Reply> {
		const parsed = await body(request);
		if (parsed.isErr()) return parsed;
		const { email, role } = parsed.value;
		const opened = this.#open(request, id, ["owner"]);
		if (opened.isErr()) return opened;
		const { document } = opened.value;
		if (role !== "editor" && role !== "viewer" && role !== null) {
			return Result.err(badRequest("Unknown role."));
		}
		const member = typeof email === "string" ? this.#store.userByEmail(email.trim()) : undefined;
		if (!member) {
			const message = "Nobody here has an account with that email.";
			return Result.err(new ApiError({ status: 404, message }));
		}
		if (member.id === document.ownerId) {
			return Result.err(badRequest("The owner always has full access."));
		}
		this.#store.setMember(document.id, member.id, role);
		await exports.Room.getByName(document.id).accessChanged();
		return Result.ok({ ok: true });
	}
}
