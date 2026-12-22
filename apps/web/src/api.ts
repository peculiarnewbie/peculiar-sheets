import type { Role } from "@peculiarnewbie/sheet-core";
import { Result, type Result as ResultType, TaggedError } from "better-result";

export class RequestError extends TaggedError("RequestError")<{
	status: number;
	message: string;
}> {}

export interface User {
	id: string;
	email: string;
	name: string;
	isAdmin: boolean;
}
export interface Me {
	user: User | null;
	needsSetup: boolean;
	signups: "open" | "invite";
}
export interface DocumentListing {
	id: string;
	title: string;
	updatedAt: number;
	trashedAt: number | null;
	role: Role;
	ownerName: string;
}
export type LinkAccess = "none" | "viewer" | "editor";
export interface Sharing {
	linkAccess: LinkAccess;
	members: { userId: string; name: string; email: string; role: Role }[];
}

export async function call<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<ResultType<T, RequestError>> {
	const response = await Result.tryPromise({
		try: () =>
			fetch(`/api${path}`, {
				method,
				...(body === undefined ? {} : { body: body instanceof Blob ? body : JSON.stringify(body) }),
			}),
		catch: () => new RequestError({ status: 0, message: "Can't reach the server." }),
	});
	if (response.isErr()) return Result.err(response.error);
	const { ok, status } = response.value;
	const data: unknown = await response.value.json().catch(() => undefined);
	if (ok) return Result.ok(data as T);
	const message =
		typeof data === "object" && data !== null && "error" in data
			? String(data.error)
			: `The server answered with an error (${status}).`;
	return Result.err(new RequestError({ status, message }));
}
