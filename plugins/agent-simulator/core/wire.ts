// Messages across the plug-in socket. The page never gets an ADB port,
// a machine path, credentials or a list of physical phones.
export type Platform = "ios" | "android";
export type Mode = "standard" | "light";
// Only a part opened by the worker follows a run. User-opened views never
// time out because an unrelated agent finished.
export const FOLLOW = "follow:";
export const REVIEW_MS = 15_000;
export function warmMs(device: { platform: Platform; mode: Mode | "preview" }) {
	if (device.mode === "preview") return 30_000;
	if (device.platform === "android") return 120_000;
	// Reuse either iPhone through a short rebuild. A cold boot also
	// regenerates system snapshots on disk. This does not extend a lease.
	return 180_000;
}

// Persisting SimSlim's overrides before boot requires iOS 18.5 or later.
// Unknown runtimes must not result in an attempted copy or a stock boot.
export function supportsLightPhone(runtime: string) {
	const version = /^iOS (\d+)(?:\.(\d+))?(?:\.\d+)?$/.exec(runtime);
	return !!version && (Number(version[1]) > 18 || (Number(version[1]) === 18 && Number(version[2]) >= 5));
}
export const APK_PICKER = "apk:new";
export const APK_CHUNK = 256 * 1024;
export const APK_LIMIT = 512 * 1024 * 1024;
export function apkLabel(name: unknown): name is string {
	return (
		typeof name === "string" &&
		name.length > 4 &&
		name.length <= 255 &&
		!/[\\/\p{Cc}\p{Cf}]/u.test(name) &&
		/\.apk$/i.test(name)
	);
}
export type Device = {
	id: string;
	platform: Platform;
	name: string;
	runtime: string;
	state: "off" | "starting" | "on" | "stopping";
	mode: Mode | "preview";
	webView?: boolean;
	owned: boolean;
	agent: "mine" | "other" | "none";
	viewers: number;
	memory?: number;
	idleUntil?: number;
};
export type Point = { x: number; y: number };
export type Gesture =
	| ({ kind: "touch"; phase: "down" | "move" | "up" } & Point)
	| ({ kind: "tap" } & Point)
	| ({ kind: "swipe"; to: Point; ms: number } & Point)
	| { kind: "button"; key: "home" | "back" | "apps" | "rotate" | "wake" }
	| { kind: "key"; code: string; shift: boolean }
	| { kind: "text"; text: string };
export type ClientMessage =
	| { kind: "list" }
	| { kind: "apk"; name: string; size: number; ownBuild: true; webView?: boolean }
	| { kind: "watch"; id: string }
	| { kind: "start"; id: string; mode: Mode }
	| { kind: "stop"; id: string }
	| { kind: "leave"; quiet?: boolean }
	| { kind: "control"; on: boolean }
	| { kind: "input"; gesture: Gesture }
	| { kind: "capture" }
	| { kind: "ack"; seq: number }
	| { kind: "pong" };
export type ServerMessage =
	| { kind: "list"; devices: Device[]; preferred?: string; missing: string[] }
	| { kind: "status"; id: string; driver: "me" | "other" | "agent" | "free"; slow: boolean }
	| { kind: "error"; message: string; fatal: boolean }
	| { kind: "ready"; id: string }
	| { kind: "upload"; offset: number }
	| { kind: "ping" };
export const JPEG = 1,
	SCREENSHOT = 2,
	PNG = 3;
export const HEADER = 6; // tag, rotation in quarter turns, u32 BE sequence
export function validId(id: unknown): id is string {
	return (
		typeof id === "string" &&
		/^(?:(?:ios|apk):[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|android:[a-z0-9][a-z0-9_.-]{0,95})$/i.test(id)
	);
}
export function point(v: unknown): v is Point {
	return (
		!!v &&
		typeof v === "object" &&
		"x" in v &&
		"y" in v &&
		typeof v.x === "number" &&
		typeof v.y === "number" &&
		v.x >= 0 &&
		v.x <= 1 &&
		v.y >= 0 &&
		v.y <= 1
	);
}
export function validGesture(v: unknown): v is Gesture {
	if (!v || typeof v !== "object") return false;
	const m = v as Gesture;
	switch (m.kind) {
		case "tap":
			return point(m);
		case "touch":
			return point(m) && ["down", "up", "move"].includes(m.phase);
		case "swipe":
			return point(m) && point(m.to) && Number.isInteger(m.ms) && m.ms >= 50 && m.ms <= 2000;
		case "button":
			return ["home", "back", "apps", "rotate", "wake"].includes(m.key);
		case "key":
			return (
				typeof m.code === "string" &&
				/^(Key[A-Z]|Digit[0-9]|Tab|Enter|Backspace|Delete|Escape|Space|Arrow(Up|Down|Right|Left)|Minus|Equal|Comma|Period|Slash|Semicolon|Quote|Backquote|Backslash|Bracket(Left|Right))$/.test(
					m.code,
				) &&
				typeof m.shift === "boolean"
			);
		case "text":
			return typeof m.text === "string" && m.text.length > 0 && m.text.length <= 2048 && !m.text.includes("\0");
		default:
			return false;
	}
}

export function parseClient(v: unknown): ClientMessage | undefined {
	if (!v || typeof v !== "object") return;
	const m = v as ClientMessage;
	switch (m.kind) {
		case "list":
		case "pong":
		case "capture":
			return m;
		case "leave":
			return m.quiet === undefined || typeof m.quiet === "boolean" ? m : undefined;
		case "apk":
			return m.ownBuild === true &&
				(m.webView === undefined || typeof m.webView === "boolean") &&
				apkLabel(m.name) &&
				Number.isSafeInteger(m.size) &&
				m.size > 0 &&
				m.size <= APK_LIMIT
				? m
				: undefined;
		case "watch":
		case "stop":
			return validId(m.id) ? m : undefined;
		case "start":
			return validId(m.id) && !m.id.startsWith("apk:") && (m.mode === "light" || m.mode === "standard")
				? m
				: undefined;
		case "control":
			return typeof m.on === "boolean" ? m : undefined;
		case "ack":
			return Number.isSafeInteger(m.seq) && m.seq >= 0 ? m : undefined;
		case "input":
			return validGesture(m.gesture) ? m : undefined;
		default:
			return;
	}
}
