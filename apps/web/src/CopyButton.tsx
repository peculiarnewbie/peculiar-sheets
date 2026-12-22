import { createSignal } from "solid-js";

/** Copies text, including on plain-HTTP origins where the clipboard API is missing. */
export function CopyButton(props: { text: string }) {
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
		<button class="button" type="button" onClick={copy}>
			{copied() ? "Copied" : "Copy link"}
		</button>
	);
}
