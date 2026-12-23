import { createSignal, Match, onSettled, Switch } from "solid-js";
import { AuthPage } from "./AuthPage";
import { call, type Me } from "./api";
import { Editor } from "./editor/Editor";
import { Home } from "./Home";
import { navigate, path } from "./navigation";

export function App() {
	const [me, setMe] = createSignal<Me | undefined>(undefined);
	const [error, setError] = createSignal("");

	async function refresh(): Promise<void> {
		const result = await call<Me>("GET", "/me");
		if (result.isErr()) setError(result.error.message);
		else setMe(result.value);
	}
	async function signedIn(): Promise<void> {
		await refresh();
		if (path().startsWith("/invite/")) navigate("/");
	}
	onSettled(() => {
		void refresh();
	});

	const documentId = () => /^\/d\/([\w-]+)$/.exec(path())?.[1];
	const invite = () => /^\/invite\/([\w-]+)$/.exec(path())?.[1];

	return (
		<Switch fallback={<p class="page-message">Loading…</p>}>
			<Match when={!me() && error()}>{(message) => <p class="page-message">{message()}</p>}</Match>
			{/* Does not wait to hear who this is; the spreadsheet loads meanwhile. */}
			<Match when={documentId()} keyed>
				{(id) => <Editor id={id} me={me()} />}
			</Match>
			<Match when={me()?.user}>{(user) => <Home user={user()} onSignedOut={refresh} />}</Match>
			<Match when={me()}>
				{(visitor) => <AuthPage me={visitor()} invite={invite()} onSignedIn={signedIn} />}
			</Match>
		</Switch>
	);
}
