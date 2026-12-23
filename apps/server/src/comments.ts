import type { Message, Op, Workbook } from "@peculiarnewbie/sheet-core";
import { Result, type Result as ResultType, TaggedError } from "better-result";

/** Someone tried to delete what another person wrote. */
export class CommentRefusedError extends TaggedError("CommentRefusedError")<{ message: string }> {}

/**
 * Sign comments with who really sent them and when, whatever the browser claims.
 * Only the author of a thread and the document's owner may delete it.
 */
export function signComments(
	ops: readonly Op[],
	author: Message["author"],
	isOwner: boolean,
	workbook: Workbook,
): ResultType<Op[], CommentRefusedError> {
	const at = Date.now();
	const signed: Op[] = [];
	for (const op of ops) {
		if (op.t === "comment" || op.t === "reply") {
			signed.push({ ...op, message: { ...op.message, author, at } });
			continue;
		}
		if (op.t === "removeComment" && !isOwner) {
			const threads = workbook.sheetName(op.sheet) ? workbook.extras(op.sheet).threads : [];
			const writer = threads.find(({ id }) => id === op.thread)?.messages[0]?.author.id;
			// Guests have no id, so nobody can tell whether a guest's comment is theirs.
			if (writer === undefined || writer !== author.id) {
				const message = "Only its author or the owner can delete a comment.";
				return Result.err(new CommentRefusedError({ message }));
			}
		}
		signed.push(op);
	}
	return Result.ok(signed);
}
