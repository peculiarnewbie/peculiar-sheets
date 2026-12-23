import { Result, type Result as ResultType } from "better-result";
import { type ApiError, badRequest } from "./errors";

export type Reply = ResultType<unknown, ApiError>;

export function json(value: unknown, init: ResponseInit = {}): Response {
	const headers = new Headers(init.headers);
	headers.set("cache-control", "no-store");
	return Response.json(value ?? null, { ...init, headers });
}

export function binary(contents: BodyInit): Response {
	return new Response(contents, {
		headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
	});
}

/** Browsers always send Origin on cross-site writes and WebSocket upgrades. */
export function isSameOrigin(request: Request): boolean {
	const origin = request.headers.get("origin");
	if (origin === null) return true;
	return URL.canParse(origin) && new URL(origin).host === request.headers.get("host");
}

/** Turns a handler's outcome into a response; anything thrown is a bug and stays private. */
export async function respond(handler: () => Reply | Promise<Reply>): Promise<Response> {
	try {
		const result = await handler();
		if (result.isErr())
			return json({ error: result.error.message }, { status: result.error.status });
		return result.value instanceof Response ? result.value : json(result.value);
	} catch (cause) {
		console.error(cause);
		return json({ error: "Something went wrong on the server." }, { status: 500 });
	}
}

export async function body(
	request: Request,
): Promise<ResultType<Record<string, unknown>, ApiError>> {
	const parsed = await Result.tryPromise({
		try: (): Promise<unknown> => request.json(),
		catch: () => badRequest("Expected JSON."),
	});
	return parsed.andThen((value) =>
		typeof value === "object" && value !== null && !Array.isArray(value)
			? Result.ok(value as Record<string, unknown>)
			: Result.err(badRequest("Expected a JSON object.")),
	);
}

export function field(input: Record<string, unknown>, name: string): ResultType<string, ApiError> {
	const value = input[name];
	return typeof value === "string" ? Result.ok(value) : Result.err(badRequest(`Missing ${name}.`));
}

export function titleFrom(value: unknown): string {
	return (typeof value === "string" ? value.trim().slice(0, 200) : "") || "Untitled spreadsheet";
}
