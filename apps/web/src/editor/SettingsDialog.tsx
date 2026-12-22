import {
	DEFAULT_LOCALE,
	describeMoment,
	getAllTimezones,
	getSupportedLocales,
	localeOf,
} from "@peculiarnewbie/sheet-core";
import { createMemo, createSignal, For, onSettled } from "solid-js";
import type { Controller } from "./controller";
import { describeNow } from "./keys";
import { numberFormats } from "./numberFormats";

/** The locales by their names, such as "German (Germany)". */
export function localeNames(): { id: string; name: string }[] {
	const languages = new Intl.DisplayNames("en", { type: "language" });
	const regions = new Intl.DisplayNames("en", { type: "region" });
	return getSupportedLocales()
		.map((id) => {
			const { language, region } = new Intl.Locale(id).maximize();
			const place = region && regions.of(region);
			return { id, name: `${languages.of(language)}${place ? ` (${place})` : ""}` };
		})
		.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Settings of the document, which are the same for everybody in it. */
export function SettingsDialog(props: { controller: Controller; close: () => void }) {
	const { session } = props.controller;
	let dialog: HTMLDialogElement | undefined;
	const { settings } = session.book();
	const [locale, setLocale] = createSignal(settings.locale ?? DEFAULT_LOCALE);
	const [timeZone, setTimeZone] = createSignal(settings.timeZone ?? "");
	const locales = localeNames();
	const zones = getAllTimezones().toSorted();
	onSettled(() => dialog?.showModal());

	const example = createMemo(() => {
		const chosen = localeOf(locale());
		const zone = timeZone();
		const number = numberFormats(chosen).find(({ label }) => label === "Number")?.example;
		const now = describeNow("both", {
			locale: chosen,
			settings: zone ? { timeZone: zone } : {},
		});
		return { number, date: describeMoment(46_053, chosen), now };
	});
	function save(): void {
		const zone = timeZone();
		session.edit([
			{ t: "settings", settings: { locale: locale(), ...(zone ? { timeZone: zone } : {}) } },
		]);
		dialog?.close();
	}
	return (
		<dialog class="dialog" ref={dialog} onClose={() => props.close()} aria-label="Settings">
			<header>
				<h2>Settings of this spreadsheet</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => dialog?.close()}>
					✕
				</button>
			</header>
			<div class="settings-form">
				<label class="chart-field">
					Locale
					<select onChange={(event) => setLocale(event.currentTarget.value)}>
						<For each={locales}>
							{({ id, name }) => (
								<option value={id} selected={id === locale()}>
									{name}
								</option>
							)}
						</For>
					</select>
				</label>
				<p class="panel-hint">
					How numbers, dates and money are typed and shown: {example().number} and {example().date}
				</p>
				<label class="chart-field">
					Time zone
					<select onChange={(event) => setTimeZone(event.currentTarget.value)}>
						<option value="" selected={timeZone() === ""}>
							Where each person is
						</option>
						<For each={zones}>
							{(zone) => (
								<option value={zone} selected={zone === timeZone()}>
									{zone.replaceAll("_", " ")}
								</option>
							)}
						</For>
					</select>
				</label>
				<p class="panel-hint">What NOW() and TODAY() go by. It is {example().now} there.</p>
			</div>
			<footer class="dialog-actions">
				<button type="button" class="button quiet" onClick={() => dialog?.close()}>
					Cancel
				</button>
				<button type="button" class="button primary" onClick={save}>
					Save
				</button>
			</footer>
		</dialog>
	);
}
