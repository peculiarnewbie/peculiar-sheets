import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { MenuButton } from "../Menu";

const COLORS = [
	..."#000000 #434343 #666666 #999999 #b7b7b7 #d9d9d9 #efefef #ffffff".split(" "),
	..."#c62828 #e65100 #f9a825 #2e7d32 #00838f #1565c0 #4527a0 #ad1457".split(" "),
	..."#ef9a9a #ffcc80 #fff59d #a5d6a7 #80deea #90caf9 #b39ddb #f48fb1".split(" "),
	..."#fdecea #fff3e0 #fffde7 #e8f5e9 #e0f7fa #e3f2fd #ede7f6 #fce4ec".split(" "),
];

/** Opens a palette, and shows the current colour below its symbol. */
export function ColorButton(props: {
	label: string;
	current: string | undefined;
	/** What to call having no colour at all, if that is possible. */
	clear?: string;
	choose: (color: string) => void;
	children: JSX.Element;
}) {
	return (
		<MenuButton
			label={props.label}
			panel={(close) => (
				<>
					<Show when={props.clear}>
						<button
							type="button"
							onClick={() => {
								close();
								props.choose("");
							}}
						>
							{props.clear}
						</button>
					</Show>
					<div class="swatches">
						<For each={COLORS}>
							{(color) => (
								<button
									type="button"
									title={color}
									aria-label={color}
									style={`background:${color}`}
									onClick={() => {
										close();
										props.choose(color);
									}}
								/>
							)}
						</For>
					</div>
				</>
			)}
		>
			<span class="color-tool" style={`--current:${props.current ?? "transparent"}`}>
				{props.children}
			</span>
		</MenuButton>
	);
}
