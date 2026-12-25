import { connect, type Socket } from "node:net";
import type { Preview } from "./apk.ts";
import { type Frame, Notice } from "./machine.ts";
import type { LiveFeed } from "./rack.ts";
import { type Gesture, type Point, validGesture } from "./wire.ts";

const interrupted = () => new Notice("APK 미리보기 연결이 끊겼어요. 앱을 다시 열어 주세요.");

// One authenticated, serial command lane and, while visible, a second
// connection for images. No control credentials or ports leave this process.
export class Channel {
	#socket: Socket;
	#source: AsyncIterator<Buffer>;
	#rest: Buffer = Buffer.alloc(0);
	constructor(port: number, signal: AbortSignal) {
		signal.throwIfAborted();
		this.#socket = connect({ host: "127.0.0.1", port, signal });
		this.#socket.on("error", () => {});
		this.#source = this.#socket[Symbol.asyncIterator]();
		this.#socket.setNoDelay();
		this.#socket.on("timeout", () => this.close());
	}
	close() {
		this.#socket.destroy();
	}
	async #more() {
		const part = await this.#source.next();
		if (part.done) throw interrupted();
		this.#rest = part.value;
	}
	async take(n: number) {
		if (n < 1 || n > 8 * 1024 * 1024) throw interrupted();
		if (this.#rest.length >= n) {
			const out = this.#rest.subarray(0, n);
			this.#rest = this.#rest.subarray(n);
			return out;
		}
		const data = Buffer.allocUnsafe(n);
		let at = 0;
		while (at < n) {
			if (!this.#rest.length) await this.#more();
			const len = Math.min(n - at, this.#rest.length);
			this.#rest.copy(data, at, 0, len);
			at += len;
			this.#rest = this.#rest.subarray(len);
		}
		return data;
	}
	send(line: string) {
		if (/[\r\n\0]/.test(line) || !this.#socket.writable) throw interrupted();
		this.#socket.write(`${line}\n`);
	}
	async ask(line: string, timeout = 7000) {
		this.#socket.setTimeout(timeout);
		try {
			this.send(line);
			let data = Buffer.alloc(0);
			while (data.length < 32768) {
				if (!this.#rest.length) await this.#more();
				const nl = this.#rest.indexOf(10);
				if (nl !== -1) {
					const part = this.#rest.subarray(0, nl);
					this.#rest = this.#rest.subarray(nl + 1);
					return Buffer.concat([data, part]).toString("utf8").trim();
				}
				data = Buffer.concat([data, this.#rest]);
				this.#rest = Buffer.alloc(0);
			}
			throw interrupted();
		} catch {
			this.close();
			throw interrupted();
		} finally {
			this.#socket.setTimeout(0);
		}
	}
}

// The control channel accepts only these commands, never a raw line from
// an agent or browser. type64 preserves Unicode, whitespace and line breaks.
const coord = (v: number, span: number) => Math.max(0, Math.min(span - 1, Math.round(v * span)));
export function apkCommand(g: Gesture, key: string | undefined, width: number, height: number) {
	if (!validGesture(g)) throw interrupted();
	const xy = (p: Point) => `${coord(p.x, width)} ${coord(p.y, height)}`;
	let line: string;
	switch (g.kind) {
		case "tap":
			line = `tap ${xy(g)}`;
			break;
		case "touch":
			line = `touch ${g.phase} ${xy(g)}`;
			break;
		case "swipe":
			line = `swipe ${xy(g)} ${xy(g.to)} ${g.ms}`;
			break;
		case "text":
			line = `type64 ${Buffer.from(g.text).toString("base64")}`;
			break;
		case "key":
			if (!key || !/^[A-Za-z_0-9]+$/.test(key)) throw interrupted();
			line = `key ${key}${g.shift ? " 1 shift" : ""}`;
			break;
		case "button":
			if (g.key === "back") line = "back";
			else if (g.key === "rotate") line = height >= width ? "rotate landscape" : "rotate portrait";
			else throw new Notice("APK 미리보기에는 홈과 앱 전환기가 없어요.");
			break;
	}

	return line;
}

export function jpegPacket(data: Buffer) {
	if (data.length < 24 || data.readUInt16BE(20) !== 0xffd8) throw interrupted();
	const w = data.readUInt32BE(0),
		h = data.readUInt32BE(4);
	const width = w >>> 16 || w & 65535,
		height = h >>> 16 || h & 65535;
	if (
		!width ||
		!height ||
		width > 4096 ||
		height > 4096 ||
		!(w & 65535) ||
		!(h & 65535) ||
		(w & 65535) > width ||
		(h & 65535) > height
	)
		throw interrupted();
	return { width, height, bytes: data.subarray(20) };
}

export class PreviewFeed implements LiveFeed {
	readonly slow = false;
	#controller = new AbortController();
	#preview: Preview;
	#show: (f: Frame) => void;
	#fail: (err: Notice) => void;
	#first?: NodeJS.Timeout;
	#fps = 12;
	last?: Frame;
	constructor(preview: Preview, show: (f: Frame) => void, fail: (err: Notice) => void) {
		this.#preview = preview;
		this.#show = show;
		this.#fail = fail;
	}
	setRotation(_n: number) {
		/* The runtime rotates its own framebuffer. */
	}
	tune(interacting: boolean) {
		const fps = interacting ? 30 : 12;
		if (this.#fps === fps) return;
		this.#fps = fps;
		this.#preview.limit(fps);
	}
	start() {
		this.#first = setTimeout(() => this.#fail(interrupted()), 14000);
		void this.#read().catch(() => {
			if (!this.#controller.signal.aborted) this.#fail(interrupted());
		});
	}
	async #read() {
		const signal = this.#controller.signal;
		const conn = await this.#preview.channel(signal);
		try {
			if (!(await conn.ask("stream 80 jpeg bars")).startsWith("ok stream")) throw interrupted();
			this.#preview.limit(this.#fps);
			let portrait = true;
			conn.send("viewport 540 1200");
			while (!signal.aborted) {
				const n = (await conn.take(4)).readUInt32BE(0);
				const packet = jpegPacket(await conn.take(n));
				if (signal.aborted) break;
				this.#preview.geometry(packet.width, packet.height);
				const upright = packet.width <= packet.height;
				if (portrait !== upright) {
					portrait = upright;
					conn.send(portrait ? "viewport 540 1200" : "viewport 1200 540");
				}
				if (this.#first) {
					clearTimeout(this.#first);
					this.#first = undefined;
				}
				if (this.last?.bytes.equals(packet.bytes)) continue;
				this.last = { bytes: packet.bytes, rotation: 0 };
				this.#show(this.last);
			}
		} finally {
			conn.close();
		}
	}
	close() {
		clearTimeout(this.#first);
		this.#controller.abort();
		this.last = undefined;
		this.#preview.limit(5);
	}
}
