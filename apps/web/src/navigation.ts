import { createSignal } from "solid-js";

const [path, setPath] = createSignal(location.pathname);
window.addEventListener("popstate", () => setPath(location.pathname));

export { path };

let news = "";
/** What the last page wanted people to know on this one. Gone once it was asked for. */
export function takeNews(): string {
	const taken = news;
	news = "";
	return taken;
}

export function navigate(to: string, about = ""): void {
	news = about;
	history.pushState(null, "", to);
	setPath(location.pathname);
}

/** Follow an in-app link without reloading; leave modified clicks to the browser. */
export function followLink(event: MouseEvent & { currentTarget: HTMLAnchorElement }): void {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
		return;
	event.preventDefault();
	navigate(event.currentTarget.pathname);
}
