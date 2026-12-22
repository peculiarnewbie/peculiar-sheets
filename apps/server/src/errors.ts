import { TaggedError } from "better-result";

/** An expected failure that maps directly to an HTTP response. */
export class ApiError extends TaggedError("ApiError")<{ status: number; message: string }> {}

export const unauthorized = () => new ApiError({ status: 401, message: "Sign in to continue." });
export const forbidden = () =>
	new ApiError({ status: 403, message: "You don't have permission to do that." });
export const notFound = () => new ApiError({ status: 404, message: "Not found." });
export const badRequest = (message: string) => new ApiError({ status: 400, message });
