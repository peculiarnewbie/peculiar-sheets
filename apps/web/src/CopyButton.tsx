import { createSignal, Show } from "solid-js";
import { Icon } from "./editor/Icon";

/** Copies text, including on plain-HTTP origins where the clipboard API is missing. */
export function CopyButton(props: { text: string; compact?: boolean }) {
	const [copied, setCopied] = createSignal(false);
	function copy(): void {
		const onCopy = (event: ClipboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			event.clipboardData?.setData("text/plain", props.text);
		};
		document.addEventListener("copy", onCopy, true);
		setCopied(document.execCommand("copy"));
		document.removeEventListener("copy", onCopy, true);
		setTimeout(() => setCopied(false), 1_500);
	}
	return (
		<Show
			when={props.compact}
			fallback={
				<button class="button" type="button" onClick={copy}>
					{copied() ? "Copied" : "Copy link"}
				</button>
			}
		>
			<button class="tool" type="button" title="Copy link" aria-label="Copy link" onClick={copy}>
				<Icon name={copied() ? "check" : "copy"} />
			</button>
		</Show>
	);
}
