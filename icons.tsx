const paths = {
	apk: "m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5m-9 5v10M8 5l9 5",
	upload: "M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
	phone: "M8 2h8a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3ZM10 5h4M10 19h4",
	handset:
		"M7 2h10q1.5 0 1.5 1.5v17Q18.5 22 17 22H7q-1.5 0-1.5-1.5v-17Q5.5 2 7 2ZM12 5h.01M9 18.7h.01M12 18.7h.01M15 18.7h.01",
	home: "m3 10 8-7q1-.8 2 0l8 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM9 17h6",
	back: "m12 5-7 7 7 7M5 12h15",
	rotate: "M7 4.5H4V1.6M4 4.5A10 10 0 0 1 22 10M17 19.5h3v3M20 19.5A10 10 0 0 1 2 14M6 10l6-5 6 8-6 5Z",
	attach:
		"m11.2 17.4 7.5-7.5a4.5 4.5 0 0 0-6.4-6.4l-9 9a6 6 0 0 0 8.5 8.5l7.1-7.1M7 15.7l8.6-8.6M7 15.7a2.6 2.6 0 0 0 3.7 1.8l.5-.4",
	camera:
		"M8 6l1.6-2.5h4.8L16 6h3.5A2.5 2.5 0 0 1 22 8.5V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.5A2.5 2.5 0 0 1 4.5 6ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
	pointer: "m4 3 16 9-7 1.8L9 20Z",
	keyboard:
		"M4 5H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M9 15h6",
	power: "M12 2v10M6.5 5a9 9 0 1 0 11 0",
	down: "m6 9 6 6 6-6",
	more: "M5 12h.01M12 12h.01M19 12h.01",
	refresh: "M20 5v6h-6M20 11a8 8 0 1 0-1.8 6",
	border: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3",
	apps: "M6 8h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM9 5V4a1 1 0 0 1 1-1h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2",
	check: "m4 12 5 5 11-11",
	pause: "M8 6v12M16 6v12",
	close: "m6 6 12 12M6 18 18 6",
	watch: "M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
	play: "M6 4v16l14-8Z",
	bolt: "m14 2-10 12h7l-1 8 10-12h-7Z",
	wake: "M5 16a7 7 0 0 1 14 0M2 20h20M12 2v3M3 7l2 2M21 7l-2 2",
};
export type SymbolName = keyof typeof paths;
export function Icon({ name, size = 18 }: { name: SymbolName; size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth={name === "more" || name === "pause" ? 3.3 : 1.8}
			fill="none"
			aria-hidden="true"
		>
			<path d={paths[name]} />
		</svg>
	);
}
export function PhoneIcon() {
	return <Icon name="phone" size={20} />;
}
export function PlatformIcon({ ios }: { ios: boolean }) {
	return <Icon name={ios ? "phone" : "handset"} size={17} />;
}
