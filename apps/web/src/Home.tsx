import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { call, type DocumentListing, type User } from "./api";
import { CopyButton } from "./CopyButton";
import { startEngine } from "./engine";
import { convert } from "./files/convert";
import { MenuButton, type MenuItem } from "./Menu";
import { followLink, navigate } from "./navigation";

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function Home(props: { user: User; onSignedOut: () => Promise<void> }) {
	const [documents, setDocuments] = createSignal<DocumentListing[] | undefined>(undefined);
	const [query, setQuery] = createSignal("");
	const [showTrash, setShowTrash] = createSignal(false);
	const [notice, setNotice] = createSignal("");
	const [inviteLink, setInviteLink] = createSignal("");
	const [busy, setBusy] = createSignal("");
	let filePicker: HTMLInputElement | undefined;

	async function refresh(): Promise<void> {
		const result = await call<DocumentListing[]>("GET", "/documents");
		if (result.isErr()) setNotice(result.error.message);
		else setDocuments(result.value);
	}
	onSettled(() => {
		document.title = "Peculiar Sheets";
		void refresh();
		// Ready by the time a spreadsheet is opened, which also reports it if this fails.
		startEngine().catch(() => {});
	});

	const visible = createMemo(() => {
		const words = query().trim().toLowerCase();
		return (documents() ?? []).filter(
			(entry) =>
				(entry.trashedAt !== null) === showTrash() && entry.title.toLowerCase().includes(words),
		);
	});

	async function change(method: string, path: string, body?: unknown): Promise<void> {
		const result = await call(method, path, body);
		setNotice(result.isErr() ? result.error.message : "");
		await refresh();
	}
	async function open(label: string, path: string, body?: unknown, news = ""): Promise<void> {
		setNotice("");
		setBusy(label);
		const result = await call<{ id: string }>("POST", path, body);
		setBusy("");
		if (result.isErr()) setNotice(result.error.message);
		else navigate(`/d/${result.value.id}`, news);
	}
	async function importFile(file: File): Promise<void> {
		const match = /^(.*)\.(xlsx|csv)$/i.exec(file.name);
		if (!match) {
			setNotice("Choose an .xlsx or .csv file.");
			return;
		}
		setNotice("");
		setBusy("Importing…");
		const isCsv = match[2]?.toLowerCase() === "csv";
		const input = new Uint8Array(await file.arrayBuffer());
		const converted = await convert(isCsv ? "import-csv" : "import-xlsx", input);
		setBusy("");
		if (converted.isErr()) {
			setNotice(converted.error.message);
			return;
		}
		const title = encodeURIComponent(match[1] ?? "");
		const { output, news } = converted.value;
		await open("Importing…", `/documents?title=${title}`, new Blob([output]), news);
	}
	async function invite(): Promise<void> {
		const result = await call<{ token: string }>("POST", "/invites");
		if (result.isErr()) setNotice(result.error.message);
		else setInviteLink(`${location.origin}/invite/${result.value.token}`);
	}
	async function signOut(): Promise<void> {
		await call("POST", "/logout");
		await props.onSignedOut();
	}

	function actions(entry: DocumentListing): MenuItem[] {
		const path = `/documents/${entry.id}`;
		if (entry.trashedAt !== null) {
			return [
				{ label: "Restore", run: () => void change("PATCH", path, { trashed: false }) },
				{
					label: "Delete forever",
					danger: true,
					run: () => {
						if (confirm(`Permanently delete “${entry.title}”? This can't be undone.`)) {
							void change("DELETE", path);
						}
					},
				},
			];
		}
		return [
			{
				label: "Rename",
				disabled: entry.role === "viewer",
				run: () => {
					const title = prompt("Name", entry.title);
					if (title !== null) void change("PATCH", path, { title });
				},
			},
			{ label: "Make a copy", run: () => void open("Copying…", `${path}/copy`) },
			{
				label: "Move to trash",
				danger: true,
				disabled: entry.role !== "owner",
				run: () => void change("PATCH", path, { trashed: true }),
			},
		];
	}

	return (
		<div class="home">
			<header class="home-header">
				<img src="/icon.svg" alt="" width="32" height="32" />
				<strong>Peculiar Sheets</strong>
				<input
					class="search"
					type="search"
					placeholder="Search by name"
					aria-label="Search by name"
					value={query()}
					onInput={(event) => setQuery(event.currentTarget.value)}
				/>
				<MenuButton
					label="Account"
					class="button quiet"
					items={[
						...(props.user.isAdmin ? [{ label: "Invite someone", run: () => void invite() }] : []),
						{ label: "Sign out", run: () => void signOut() },
					]}
				>
					{props.user.name}
				</MenuButton>
			</header>
			<main>
				<div class="home-actions">
					<h1>{showTrash() ? "Trash" : "Spreadsheets"}</h1>
					<button
						class="button quiet"
						type="button"
						onClick={() => setShowTrash((value) => !value)}
					>
						{showTrash() ? "Back to spreadsheets" : "Trash"}
					</button>
					<button class="button" type="button" onClick={() => filePicker?.click()}>
						Import .xlsx or .csv
					</button>
					<input
						ref={filePicker}
						type="file"
						accept=".xlsx,.csv"
						hidden
						onChange={(event) => {
							const file = event.currentTarget.files?.[0];
							event.currentTarget.value = "";
							if (file) void importFile(file);
						}}
					/>
					<button
						class="button primary"
						type="button"
						onClick={() => void open("Creating…", "/documents")}
					>
						New spreadsheet
					</button>
				</div>
				<Show when={busy() || notice()}>
					<p class="notice" role="status">
						{busy() || notice()}
					</p>
				</Show>
				<Show when={inviteLink()}>
					<div class="notice">
						<label>
							Send this link to one person. It works once, within 7 days.
							<input
								readonly
								value={inviteLink()}
								onFocus={(event) => event.currentTarget.select()}
							/>
						</label>
						<CopyButton text={inviteLink()} />
					</div>
				</Show>
				<Show when={documents()} fallback={<p class="empty">Loading…</p>}>
					<Show
						when={visible().length > 0}
						fallback={
							<p class="empty">
								{query()
									? "Nothing matches that name."
									: showTrash()
										? "The trash is empty."
										: "No spreadsheets yet. Create one, or import a file you already have."}
							</p>
						}
					>
						<ul class="documents">
							<For each={visible()}>
								{(entry) => (
									<li>
										<Show
											when={entry.trashedAt === null}
											fallback={<span class="document-title">{entry.title}</span>}
										>
											<a class="document-title" href={`/d/${entry.id}`} onClick={followLink}>
												{entry.title}
											</a>
										</Show>
										<span class="document-owner">
											{entry.role === "owner" ? "You" : entry.ownerName}
										</span>
										<time>{dates.format(entry.updatedAt)}</time>
										<MenuButton label={`Actions for ${entry.title}`} items={actions(entry)}>
											⋯
										</MenuButton>
									</li>
								)}
							</For>
						</ul>
					</Show>
				</Show>
			</main>
		</div>
	);
}
