import { TaggedError } from "better-result";

/** The operation is malformed or outside the sheet; it was never applied. */
export class InvalidOpError extends TaggedError("InvalidOpError")<{ message: string }> {}

/** The engine refused a well-formed operation; document state is unchanged. */
export class EngineRejectedError extends TaggedError("EngineRejectedError")<{
	message: string;
	cause: unknown;
}> {}

/** The sender's base revision is not one this document can rebase from. */
export class UnknownRevisionError extends TaggedError("UnknownRevisionError")<{
	message: string;
	base: number;
	revision: number;
}> {}

export function errorMessage(cause: unknown): string {
	return cause instanceof Error && cause.message ? cause.message : String(cause);
}
