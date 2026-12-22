import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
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
		<Show when={me()} fallback={<p class="page-message">{error() || "Loading…"}</p>}>
			{(current) => (
				<Switch>
					<Match when={documentId()} keyed>
						{(id) => <Editor id={id} me={current()} />}
					</Match>
					<Match when={current().user}>
						{(user) => <Home user={user()} onSignedOut={refresh} />}
					</Match>
					<Match when={!current().user}>
						<AuthPage me={current()} invite={invite()} onSignedIn={signedIn} />
					</Match>
				</Switch>
			)}
		</Show>
	);
}
