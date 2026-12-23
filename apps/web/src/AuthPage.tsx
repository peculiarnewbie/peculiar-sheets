import { createSignal, Show } from "solid-js";
import { call, type Me } from "./api";

interface AuthPageProps {
	me: Me;
	invite: string | undefined;
	onSignedIn: () => Promise<void>;
}

export function AuthPage(props: AuthPageProps) {
	const [wantsAccount, setWantsAccount] = createSignal(false);
	const [error, setError] = createSignal("");
	const [busy, setBusy] = createSignal(false);
	const canSignUp = () =>
		props.me.needsSetup || props.me.signups === "open" || Boolean(props.invite);
	const signingUp = () => props.me.needsSetup || Boolean(props.invite) || wantsAccount();

	async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }): Promise<void> {
		event.preventDefault();
		const input = Object.fromEntries(new FormData(event.currentTarget));
		const creating = signingUp();
		setBusy(true);
		setError("");
		const result = creating
			? await call("POST", "/signup", {
					...input,
					...(props.invite ? { invite: props.invite } : {}),
				})
			: await call("POST", "/login", input);
		setBusy(false);
		if (result.isErr()) setError(result.error.message);
		else await props.onSignedIn();
	}

	return (
		<main class="auth">
			<form class="auth-card" onSubmit={submit}>
				<img src="/icon.svg" alt="" width="40" height="40" />
				<h1>
					{props.me.needsSetup
						? "Set up Peculiar Sheets"
						: signingUp()
							? "Create your account"
							: "Sign in"}
				</h1>
				<Show when={props.me.needsSetup}>
					<p>This first account can invite everyone else.</p>
					<label>
						Setup code
						<input name="setupCode" autocomplete="off" required />
						<small>The SETUP_CODE secret chosen when this was deployed.</small>
					</label>
				</Show>
				<Show when={signingUp()}>
					<label>
						Name
						<input name="name" autocomplete="name" required maxlength="100" />
					</label>
				</Show>
				<label>
					Email
					<input name="email" type="email" autocomplete="username" required />
				</label>
				<label>
					Password
					<input
						name="password"
						type="password"
						autocomplete={signingUp() ? "new-password" : "current-password"}
						minlength={signingUp() ? 10 : undefined}
						required
					/>
					<Show when={signingUp()}>
						<small>At least 10 characters.</small>
					</Show>
				</label>
				<Show when={error()}>
					<p class="form-error" role="alert">
						{error()}
					</p>
				</Show>
				<button class="button primary" type="submit" disabled={busy()}>
					{signingUp() ? "Create account" : "Sign in"}
				</button>
				<Show when={canSignUp() && !props.me.needsSetup && !props.invite}>
					<button
						class="button quiet"
						type="button"
						onClick={() => setWantsAccount((value) => !value)}
					>
						{wantsAccount() ? "I already have an account" : "Create an account"}
					</button>
				</Show>
			</form>
		</main>
	);
}
