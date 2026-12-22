import { createSignal, For, onSettled, Show } from "solid-js";
import { call, type LinkAccess, type Sharing } from "../api";
import { CopyButton } from "../CopyButton";

export function ShareDialog(props: { id: string; close: () => void }) {
	const [sharing, setSharing] = createSignal<Sharing | undefined>(undefined);
	const [error, setError] = createSignal("");
	const [role, setRole] = createSignal<"viewer" | "editor">("editor");
	let dialog: HTMLDialogElement | undefined;
	const path = () => `/documents/${props.id}`;

	async function refresh(): Promise<void> {
		const result = await call<Sharing>("GET", `${path()}/sharing`);
		if (result.isErr()) setError(result.error.message);
		else setSharing(result.value);
	}
	async function change(method: string, target: string, body: unknown): Promise<boolean> {
		const result = await call(method, target, body);
		setError(result.isErr() ? result.error.message : "");
		await refresh();
		return result.isOk();
	}
	const setMember = (email: string, next: "viewer" | "editor" | null) =>
		change("PUT", `${path()}/sharing`, { email, role: next });

	onSettled(() => {
		dialog?.showModal();
		void refresh();
	});

	async function add(event: SubmitEvent & { currentTarget: HTMLFormElement }): Promise<void> {
		event.preventDefault();
		const form = event.currentTarget;
		const email = String(new FormData(form).get("email") ?? "");
		if (await setMember(email, role())) form.reset();
	}

	return (
		<dialog class="dialog" ref={dialog} onClose={() => props.close()} aria-label="Share">
			<header>
				<h2>Share</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => dialog?.close()}>
					✕
				</button>
			</header>
			<form class="share-add" onSubmit={add}>
				<input
					name="email"
					type="email"
					required
					placeholder="Email of someone with an account"
					aria-label="Email"
				/>
				<select
					aria-label="Access for this person"
					onChange={(event) =>
						setRole(event.currentTarget.value === "viewer" ? "viewer" : "editor")
					}
				>
					<option value="editor">Can edit</option>
					<option value="viewer">Can view</option>
				</select>
				<button class="button primary" type="submit">
					Add
				</button>
			</form>
			<Show when={error()}>
				<p class="form-error" role="alert">
					{error()}
				</p>
			</Show>
			<Show when={sharing()} fallback={<p>Loading…</p>}>
				{(current) => (
					<>
						<ul class="members">
							<For each={current().members} keyed={(member) => member.userId}>
								{(member) => (
									<li>
										<span>
											{member().name}
											<small>{member().email}</small>
										</span>
										<Show when={member().role !== "owner"} fallback={<span>Owner</span>}>
											<select
												aria-label={`Access for ${member().name}`}
												onChange={(event) => {
													const { value } = event.currentTarget;
													const next = value === "editor" || value === "viewer" ? value : null;
													void setMember(member().email, next);
												}}
											>
												<option value="editor" selected={member().role === "editor"}>
													Can edit
												</option>
												<option value="viewer" selected={member().role === "viewer"}>
													Can view
												</option>
												<option value="none">Remove</option>
											</select>
										</Show>
									</li>
								)}
							</For>
						</ul>
						<div class="share-link">
							<label>
								Anyone with the link
								<select
									onChange={(event) => {
										const linkAccess = event.currentTarget.value as LinkAccess;
										void change("PATCH", path(), { linkAccess });
									}}
								>
									<option value="none" selected={current().linkAccess === "none"}>
										Has no access
									</option>
									<option value="viewer" selected={current().linkAccess === "viewer"}>
										Can view, without an account
									</option>
									<option value="editor" selected={current().linkAccess === "editor"}>
										Can edit, without an account
									</option>
								</select>
							</label>
							<CopyButton text={`${location.origin}/d/${props.id}`} />
						</div>
					</>
				)}
			</Show>
		</dialog>
	);
}
