// One input lane per device. A move can replace another move, never a down/up
// or key. Losing control tosses queued commands and releases a held finger.

import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { bytes, type Controller, connection } from "./grpc.ts";
import { checkInput } from "./ios-surface.ts";
import { adb, BAG, child, Notice, text, type Unit } from "./machine.ts";
import type { Gesture, Point } from "./wire.ts";

const axe = "/opt/homebrew/bin/axe";
export async function orientation(d: Unit) {
	if (d.preview) return 0;
	if (d.android) {
		const raw = await adb(d, ["shell", "dumpsys", "display"]);
		const actual = Number(/mCurrentOrientation=(\d)/.exec(raw)?.[1] ?? 0);
		return (4 - actual) % 4;
	}
	if (!existsSync(axe)) return 0;
	const displays = JSON.parse(await text(axe, ["--output", "json", "displays", "--udid", d.key]));
	return (Math.round(Number(displays.data.result.activeScreen.rotation) / 90) + 4) % 4 || 0;
}
export function native(p: Point, r: number): Point {
	switch (r) {
		case 1:
			return { x: p.y, y: 1 - p.x };
		case 2:
			return { x: 1 - p.x, y: 1 - p.y };
		case 3:
			return { x: 1 - p.y, y: p.x };
		default:
			return { x: p.x, y: p.y };
	}
}
type Sender = (g: Gesture, r: number) => Promise<void>;
const keys: Record<string, string> = {
	Enter: "ENTER",
	Backspace: "DEL",
	Delete: "FORWARD_DEL",
	ArrowLeft: "DPAD_LEFT",
	ArrowRight: "DPAD_RIGHT",
	ArrowDown: "DPAD_DOWN",
	ArrowUp: "DPAD_UP",
	Tab: "TAB",
	Space: "SPACE",
	Escape: "ESCAPE",
	Slash: "SLASH",
	Period: "PERIOD",
	Comma: "COMMA",
	Minus: "MINUS",
	Equal: "EQUALS",
	BracketLeft: "LEFT_BRACKET",
	BracketRight: "RIGHT_BRACKET",
	Backslash: "BACKSLASH",
	Quote: "APOSTROPHE",
	Semicolon: "SEMICOLON",
	Backquote: "GRAVE",
};
const bad = () => new Notice("입력이 전달되지 않았어요. 기기 연결을 확인해 주세요.");
const coord = (v: number, span: number) => Math.max(0, Math.min(span - 1, Math.round(v * span)));

// Baguette computes swipe steps BEFORE normalising: at most ten input
// points per step and at least 8ms per step. A 10,000-unit square turned
// a 380ms swipe into several seconds. Fractions keep its time-based pace.
export function swipe(g: Extract<Gesture, { kind: "swipe" }>, rotation: number) {
	const a = native(g, rotation);
	const b = native(g.to, rotation);
	return {
		type: "swipe",
		width: 1,
		height: 1,
		startX: a.x,
		startY: a.y,
		endX: b.x,
		endY: b.y,
		duration: g.ms / 1000,
	};
}

const uncertain = () => new Notice("입력 결과를 확인하지 못했어요. 다시 누르기 전에 화면을 확인해 주세요.");

function apple(d: Unit, signal: AbortSignal, disconnected: () => void): Sender {
	let inflight: ((ok: boolean) => void) | undefined;
	let ended = false;
	const session = child(BAG, ["input", "--udid", d.key], signal, () => {
		ended = true;
		inflight?.(false);
		disconnected();
	});
	const lines = createInterface({ input: session.stdout });
	lines.on("line", (line) => {
		try {
			inflight?.(JSON.parse(line).ok === true);
		} catch {
			inflight?.(false);
		}
	});
	// Taps and streaming touches use native axes even in landscape.
	const at = (p: Point, r: number) => {
		const { x, y } = native(p, r);
		return { x: coord(x, 10000), y: coord(y, 10000) };
	};
	let heldAt = 0;
	let edge: string | undefined;
	const envelope = (g: Gesture, r: number) => {
		switch (g.kind) {
			case "button":
				return { type: "button", button: g.key === "apps" ? "app-switcher" : g.key === "wake" ? "power" : g.key };
			case "key":
				return { type: "key", code: g.code, modifiers: g.shift ? ["shift"] : [], duration: 0.02 };
			case "text":
				return { type: /^[ -~]{1,12}$/.test(g.text) ? "type" : "paste", text: g.text };
			case "tap":
				return { type: "tap", width: 10000, height: 10000, ...at(g, r) };
			case "swipe":
				return swipe(g, r);
			case "touch": {
				const p = at(g, r);
				if (g.phase === "down") edge = p.y > 9800 ? "bottom" : p.y < 100 ? "top" : undefined;
				return { type: `touch1-${g.phase}`, width: 10000, height: 10000, edge, ...p };
			}
		}
	};
	return async (g, r) => {
		if (ended || signal.aborted || !session.stdin.writable) throw bad();
		if (g.kind === "touch" && g.phase === "up" && performance.now() - heldAt < 38)
			await delay(38 - (performance.now() - heldAt));
		const data = envelope(g, r);
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(
				() => {
					ended = true;
					inflight?.(false);
				},
				4500 + (g.kind === "swipe" ? g.ms : 0),
			);
			inflight = (ok) => {
				clearTimeout(timeout);
				inflight = undefined;
				if (ok) resolve();
				else reject(ended ? uncertain() : bad());
			};
			session.stdin.write(`${JSON.stringify(data)}\n`);
		});
		if (g.kind === "touch" && g.phase === "down") heldAt = performance.now();
	};
}
async function android(d: Unit, signal: AbortSignal): Promise<Sender> {
	const [resolution, control] = await Promise.all([
		adb(d, ["shell", "wm", "size"]),
		connection(d, signal).catch(() => undefined),
	]);
	const last = [...resolution.matchAll(/(\d+)x(\d+)/g)].at(-1);
	if (!last) throw bad();
	const w = Number(last[1]),
		h = Number(last[2]);
	const pt = (p: Point, r: number) => {
		const n = native(p, r);
		return [coord(n.x, w), coord(n.y, h)] as const;
	};
	const shell = (...args: string[]) => adb(d, ["shell", "input", ...args], 4500, signal);
	const key = (code: string) => shell("keyevent", `KEYCODE_${code}`);
	const touch = async (c: Controller, p: Point, r: number, down: boolean) => {
		const [x, y] = pt(p, r);
		await c.touch(x, y, down);
	};
	return async (g, r) => {
		switch (g.kind) {
			case "button":
				await key(g.key === "apps" ? "APP_SWITCH" : g.key === "wake" ? "WAKEUP" : g.key.toUpperCase());
				return;
			case "key": {
				const k = keys[g.code] ?? g.code.replace(/^(Key|Digit)/, "");
				if (g.shift) await shell("keycombination", "KEYCODE_SHIFT_LEFT", `KEYCODE_${k}`);
				else await key(k);
				return;
			}
			case "text": {
				if (!control) throw new Notice("이 기기는 붙여넣기를 지원하지 않아요.");
				await control.call("setClipboard", bytes(1, [...Buffer.from(g.text)]));
				await key("PASTE");
				return;
			}
			case "touch":
				if (control) {
					await touch(control, g, r, g.phase !== "up");
					return;
				}
				await shell(
					"motionevent",
					g.phase.toUpperCase(),
					String(coord(g.x, r % 2 ? h : w)),
					String(coord(g.y, r % 2 ? w : h)),
				);
				return;
			case "tap":
				if (control) {
					await touch(control, g, r, true);
					await delay(48);
					await touch(control, g, r, false);
					return;
				}
				await shell("tap", String(coord(g.x, r % 2 ? h : w)), String(coord(g.y, r % 2 ? w : h)));
				return;
			case "swipe": {
				const [a, b] = r % 2 ? [h, w] : [w, h];
				await shell(
					"swipe",
					String(coord(g.x, a)),
					String(coord(g.y, b)),
					String(coord(g.to.x, a)),
					String(coord(g.to.y, b)),
					String(g.ms),
				);
				return;
			}
		}
	};
}

type Entry = { gesture: Gesture; resolve: () => void; reject: (err: Error) => void };
const phone = { open: apple, check: checkInput };
export class Input {
	#phone: typeof phone;
	#typedUntil = 0;
	#d: Unit;
	#active?: Promise<Sender>;
	#controller = new AbortController();
	#work: Entry[] = [];
	#busy = false;
	#closed = false;
	#point?: Point;
	#rot: number;
	#refresh: (r: number) => void;
	constructor(d: Unit, rotation: number, refresh: (r: number) => void, ios = phone) {
		this.#phone = ios;
		this.#d = d;
		this.#rot = rotation;
		this.#refresh = refresh;
	}
	get clean() {
		return !this.#busy && !this.#point && !this.#closed;
	}
	// iOS's HID helper takes longer to start than a tap. Prepare the pipe
	// alongside the first frame. Never send an event to warm it.
	prepare() {
		if (this.#d.ios && !this.#active && !this.#closed) this.#active = this.#openApple();
	}
	#openApple() {
		const signal = this.#controller.signal;
		return Promise.resolve(
			this.#phone.open(this.#d, signal, () => {
				// An idle pipe can disappear between gestures. Discard it now, not
				// on the next tap. Never resend a command whose result is unknown.
				if (!signal.aborted && !this.#busy && !this.#point && !this.#closed) this.#reset();
			}),
		);
	}
	send(gesture: Gesture) {
		return new Promise<void>((resolve, reject) => {
			if (this.#closed || this.#work.length >= 36) return reject(bad());
			const prev = this.#work.at(-1);
			if (
				gesture.kind === "touch" &&
				gesture.phase === "move" &&
				prev?.gesture.kind === "touch" &&
				prev.gesture.phase === "move"
			) {
				this.#work.pop()?.resolve();
			}
			this.#work.push({ gesture, resolve, reject });
			this.#pump();
		});
	}
	close() {
		if (this.#closed) return;
		this.#closed = true;
		// Preview commands share a serial lane with captures. Drop a queued
		// keystroke/tap on takeover, but still release a held pointer.
		if (this.#d.preview && !this.#point) this.#controller.abort();
		for (const item of this.#work.splice(0)) item.reject(bad());
		this.#pump();
	}
	#reset() {
		this.#controller.abort();
		this.#active = undefined;
		this.#typedUntil = 0;
		if (!this.#closed) this.#controller = new AbortController();
		this.#point = undefined;
	}
	#pump() {
		if (this.#busy) return;
		this.#busy = true;
		void this.#drain().finally(() => {
			this.#busy = false;
			if (this.#closed) this.#reset();
			else if (this.#work.length) this.#pump();
		});
	}
	async #drain() {
		while (this.#work.length) {
			const item = this.#work.shift()!;
			try {
				await this.#perform(item.gesture);
				if (this.#closed) item.reject(uncertain());
				else item.resolve();
			} catch (error) {
				item.reject(error instanceof Notice ? error : bad());
				this.#reset();
				for (const entry of this.#work.splice(0)) entry.reject(bad());
			}
		}
		if (this.#closed && this.#point && this.#active)
			await this.#perform({ kind: "touch", phase: "up", ...this.#point }).catch(() => {});
	}
	async #perform(g: Gesture) {
		const d = this.#d;
		if (d.preview) {
			const p = d.preview;
			this.#active ??= Promise.resolve((gesture: Gesture) =>
				p.send(
					gesture,
					gesture.kind === "key" ? (keys[gesture.code] ?? gesture.code.replace(/^(Key|Digit)/, "")) : undefined,
					this.#controller.signal,
				),
			);
		}
		if (!d.preview && g.kind === "button" && g.key === "rotate") {
			const prev = await orientation(d);
			if (d.android) {
				await adb(d, ["shell", "wm", "user-rotation", ...(prev ? ["free"] : ["lock", "1"])]);
			} else {
				await text(BAG, ["orientation", "--udid", d.key, prev ? "portrait" : "landscape-left"]);
			}
			await delay(420);
			this.#rot = await orientation(d);
			this.#refresh(this.#rot);
			if (prev === this.#rot) throw new Notice("이 화면은 회전을 지원하지 않아요.");
			return;
		}
		const s = this.#controller.signal;
		if (g.kind === "touch" && g.phase !== "down" && !this.#point) return;
		this.#active ??= d.android ? android(d, s) : this.#openApple();
		const send = await this.#active;
		if (g.kind === "touch" && g.phase === "down" && this.#point) {
			await send({ kind: "touch", phase: "up", ...this.#point }, this.#rot);
			this.#point = undefined;
		}
		// Check at gesture boundaries, not per frame. In particular a finger
		// already down must always be allowed to lift, even during takeover.
		if (d.ios && (g.kind !== "touch" || g.phase === "down")) {
			const key = g.kind === "key" || (g.kind === "text" && g.text.length === 1);
			const burst = key && performance.now() < this.#typedUntil;
			await this.#phone.check(d.key, s, burst);
			if (!burst) this.#typedUntil = key ? performance.now() + 1000 : 0;
		}
		if (this.#closed && !(g.kind === "touch" && g.phase === "up")) throw bad();
		if (g.kind === "touch") {
			this.#point = g.phase === "up" ? undefined : { x: g.x, y: g.y };
		}
		const began = performance.now();
		await send(g, this.#rot);
		// Device Hub can attach while the helper is starting or a stroke
		// is in progress. A late error is ambiguous: don't repeat the action.
		if (d.ios && g.kind !== "touch" && (g.kind === "swipe" || performance.now() - began > 400)) {
			await this.#phone.check(d.key, s, true).catch(() => {
				throw uncertain();
			});
		}
	}
}
