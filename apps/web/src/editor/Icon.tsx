/** Line icons on a 16×16 grid. */
const PATHS = {
	undo: "M5 3 2 6l3 3M2 6h7.5a3.5 3.5 0 0 1 0 7H6",
	redo: "m11 3 3 3-3 3M14 6H6.5a3.5 3.5 0 0 0 0 7H10",
	left: "M2 3h12M2 6.3h8M2 9.6h12M2 13h8",
	center: "M2 3h12M4 6.3h8M2 9.6h12M4 13h8",
	right: "M2 3h12M6 6.3h8M2 9.6h12M6 13h8",
	top: "M2 2h12M8 14V5m-3 3 3-3 3 3",
	middle: "M2 8h12M8 1v4.5M6 4l2 2 2-2M8 15v-4.5M6 12l2-2 2 2",
	bottom: "M2 14h12M8 2v9m-3-3 3 3 3-3",
	wrap: "M2 3h12M2 8h9.5a2.5 2.5 0 0 1 0 5H8m2-2-2 2 2 2M2 13h2",
	merge: "M2 3v10M14 3v10M4 8h3m-1.5-1.5L7 8 5.5 9.5M12 8H9m1.5-1.5L9 8l1.5 1.5",
	borders: "M2 2h12v12H2zM8 2v12M2 8h12",
	freeze: "M2 2h12v12H2zM2 6h12M6 2v12M2 4h12M4 2v12",
	fill: "m7 2 5 5-5 5-5-5zM7 2 5.5.7M13 10c.8 1.2 1.3 2 1.3 2.6a1.3 1.3 0 0 1-2.6 0c0-.6.5-1.4 1.3-2.6",
	down: "m4 6.5 4 4 4-4",
	up: "m4 9.5 4-4 4 4",
	check: "m3 8.5 3.5 3.5L13 5",
	copy: "M6 6h7.5v7.5H6zM3.5 10h-1V2.5H10v1",
	link: "M6.7 9.3a2.8 2.8 0 0 0 4 0l2.2-2.2a2.8 2.8 0 0 0-4-4l-1 1M9.3 6.7a2.8 2.8 0 0 0-4 0L3.1 8.9a2.8 2.8 0 0 0 4 4l1-1",
	unlink:
		"M11.4 8.6l1.5-1.5a2.8 2.8 0 0 0-4-4L7.4 4.6M4.6 7.4 3.1 8.9a2.8 2.8 0 0 0 4 4l1.5-1.5M2.5 2.5l11 11",
	rules: "M2 2h12v12H2zM2 6h12M2 10h12M4.5 4H7M4.5 8h6M4.5 12h4",
	settings:
		"M2 4.5h6.2M11.8 4.5H14M2 11.5h2.2M7.8 11.5H14M10 6.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6M6 13.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6",
	filter: "M2 3h12L9.5 8.5V13L6.5 11.5v-3z",
	find: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10M10.7 10.7 14 14",
	column: "M2 14h12M4 14V8M8 14V3M12 14V6",
	bar: "M2 2v12M2 4h6M2 8h11M2 12h8",
	line: "M2 2v12h12M4 10.5l3-4 3 2.5 4-6",
	area: "M2 14h12V6l-4 3-4-5-4 5zM2 11.5h12",
	pie: "M8 2a6 6 0 1 0 6 6H8zM10.5 1.8a6 6 0 0 1 3.7 3.7h-3.7z",
	scatter: "M2 2v12h12M5.5 10.5h.01M8 6.5h.01M10.5 9.5h.01M12.5 4h.01",
	edit: "M3 13l.7-3L11 2.7l2.3 2.3L6 12.3zM9.5 4.2l2.3 2.3",
	comment: "M2 3h12v8H8l-3 3v-3H2zM5 6h6M5 8.5h4",
	addComment: "M2 3h12v8H8l-3 3v-3H2zM8 4.8v4.4M5.8 7h4.4",
	trash: "M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9M6.7 7v4M9.3 7v4",
	history: "M2.5 8A5.5 5.5 0 1 0 4 4.2M2 2v3h3M8 5v3.5l2.3 1.3",
	script: "M5 4 1.5 8 5 12M11 4l3.5 4-3.5 4M9.5 3l-3 10",
	back: "M7 3 2.5 8 7 13M3 8h11",
	home: "m2 7 6-5 6 5v7h-4v-4H6v4H2z",
	share:
		"M6 7a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M1.5 14c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M13 4v5m-2.5-2.5h5",
} as const;

export function Icon(props: { name: keyof typeof PATHS }) {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.4"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d={PATHS[props.name]} />
		</svg>
	);
}
