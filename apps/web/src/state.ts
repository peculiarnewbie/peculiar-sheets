import { type Accessor, createSignal, getObserver } from "solid-js";

/**
 * A signal whose new value is visible to event handlers right away. Solid 2
 * otherwise commits writes at the next flush, so a handler that ends an edit and
 * then moves the selection would still see the old state in between. Tracked
 * reads use the signal as usual.
 */
export function createState<T extends object | string | number | boolean | undefined>(
	initial: T,
): [Accessor<T>, (value: T) => void] {
	let current = initial;
	const [committed, setCommitted] = createSignal<{ value: T }>({ value: initial });
	return [
		() => (getObserver() ? committed().value : current),
		(value) => {
			if (Object.is(value, current)) return;
			current = value;
			setCommitted({ value });
		},
	];
}
