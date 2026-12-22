import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Result, type Result as ResultType } from "better-result";
import { ApiError, badRequest, unauthorized } from "./errors";
import { hashPassword, verifyPassword } from "./password";
import type { Store, User } from "./store";

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = "sheets_session";

const digest = (token: string) => createHash("sha256").update(token).digest();
const hash = (token: string) => digest(token).toString("hex");
const createToken = () => randomBytes(32).toString("base64url");
const isSecret = (value: string, secret: string) => timingSafeEqual(digest(value), digest(secret));

/** Allows a burst of attempts per key, then makes the caller wait. */
class RateLimit {
	readonly #attempts = new Map<string, { count: number; resetAt: number }>();
	constructor(
		readonly limit: number,
		readonly windowMs: number,
	) {}
	take(key: string): boolean {
		const now = Date.now();
		if (this.#attempts.size > 10_000) {
			for (const [other, entry] of this.#attempts) {
				if (entry.resetAt < now) this.#attempts.delete(other);
			}
		}
		const entry = this.#attempts.get(key);
		if (!entry || entry.resetAt < now) {
			this.#attempts.set(key, { count: 1, resetAt: now + this.windowMs });
			return true;
		}
		entry.count += 1;
		return entry.count <= this.limit;
	}
}

export interface SignUp {
	email: string;
	name: string;
	password: string;
	invite?: string;
	setupCode?: string;
}

function sessionToken(cookies: string | null): string | undefined {
	const prefix = `${COOKIE}=`;
	return cookies
		?.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(prefix))
		?.slice(prefix.length);
}

export class Auth {
	readonly #perAccount = new RateLimit(10, 60_000);
	// Password hashing is slow on purpose, so one address must not be able to keep us busy.
	readonly #perAddress = new RateLimit(30, 60_000);
	/** Compared against when an address is unknown, so timing reveals nothing. */
	#decoy: Promise<string> | undefined;

	constructor(
		readonly store: Store,
		readonly config: { signups: string; setupCode: string },
	) {}

	user(cookies: string | null): User | undefined {
		const token = sessionToken(cookies);
		return token ? this.store.userBySession(hash(token)) : undefined;
	}

	requireUser(cookies: string | null): ResultType<User, ApiError> {
		const user = this.user(cookies);
		return user ? Result.ok(user) : Result.err(unauthorized());
	}

	#cookie(request: Request, token: string, maxAge: number): string {
		const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
		return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
	}

	#startSession(request: Request, userId: string): string {
		const token = createToken();
		this.store.createSession(hash(token), userId, Date.now() + SESSION_MS);
		return this.#cookie(request, token, SESSION_MS / 1000);
	}

	#limited(request: Request, account?: string): ApiError | undefined {
		const address = request.headers.get("cf-connecting-ip") ?? "";
		const allowed =
			this.#perAddress.take(address) &&
			(account === undefined || this.#perAccount.take(`${address} ${account}`));
		return allowed
			? undefined
			: new ApiError({ status: 429, message: "Too many attempts. Wait a minute." });
	}

	#mayJoin({ invite, setupCode }: SignUp): ResultType<void, ApiError> {
		if (!this.store.hasUsers()) {
			return setupCode && isSecret(setupCode.trim(), this.config.setupCode)
				? Result.ok()
				: Result.err(
						new ApiError({
							status: 403,
							message: "That isn't the SETUP_CODE this server was deployed with.",
						}),
					);
		}
		if (this.config.signups === "open") return Result.ok();
		return invite && this.store.isInviteValid(hash(invite))
			? Result.ok()
			: Result.err(
					new ApiError({
						status: 403,
						message: "You need an unused invite link to create an account here.",
					}),
				);
	}

	async signUp(
		request: Request,
		input: SignUp,
	): Promise<ResultType<{ user: User; cookie: string }, ApiError>> {
		const limited = this.#limited(request);
		if (limited) return Result.err(limited);
		const email = input.email.trim().toLowerCase();
		const name = input.name.trim();
		if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) {
			return Result.err(badRequest("Enter a valid email address."));
		}
		if (!name || name.length > 100) return Result.err(badRequest("Enter your name."));
		if (input.password.length < 10 || input.password.length > 500) {
			return Result.err(badRequest("Use a password of at least 10 characters."));
		}
		const early = this.#mayJoin(input);
		if (early.isErr()) return Result.err(early.error);

		const password = await hashPassword(input.password);
		// Others may have signed up while we were hashing, so decide again: two people
		// must not share one invite or both become the first administrator.
		return this.store.transaction(() =>
			this.#mayJoin(input).andThen(() => {
				const user = { id: crypto.randomUUID(), email, name, isAdmin: !this.store.hasUsers() };
				if (!this.store.createUser(user, password)) {
					return Result.err(
						new ApiError({ status: 409, message: "An account with this email already exists." }),
					);
				}
				if (input.invite) this.store.deleteInvite(hash(input.invite));
				return Result.ok({ user, cookie: this.#startSession(request, user.id) });
			}),
		);
	}

	async signIn(
		request: Request,
		input: { email: string; password: string },
	): Promise<ResultType<{ cookie: string }, ApiError>> {
		const email = input.email.trim().toLowerCase();
		const limited = this.#limited(request, email);
		if (limited) return Result.err(limited);
		this.#decoy ??= hashPassword(createToken());
		const account = this.store.credentials(email);
		const matches = await verifyPassword(
			input.password.slice(0, 500),
			account?.password ?? (await this.#decoy),
		);
		if (!account || !matches) {
			return Result.err(new ApiError({ status: 401, message: "Wrong email or password." }));
		}
		return Result.ok({ cookie: this.#startSession(request, account.id) });
	}

	signOut(request: Request): string {
		const token = sessionToken(request.headers.get("cookie"));
		if (token) this.store.deleteSession(hash(token));
		return this.#cookie(request, "", 0);
	}

	createInvite(user: User): string {
		const token = createToken();
		this.store.createInvite(hash(token), user.id, Date.now() + INVITE_MS);
		return token;
	}
}
