import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import type { Preview } from "./plugins/agent-simulator/core/apk.ts";
import { explain, type Frame, Notice } from "./plugins/agent-simulator/core/machine.ts";
import type { Peer, Rack } from "./plugins/agent-simulator/core/rack.ts";
import {
	APK_CHUNK,
	type ClientMessage,
	HEADER,
	JPEG,
	PNG,
	parseClient,
	SCREENSHOT,
	type ServerMessage,
} from "./plugins/agent-simulator/core/wire.ts";

// Single in-flight frame + a pointer to the newest. No arrays of frames, no
// image data in Chord state or the transcript. One slow viewer can't stall others.
export class Window implements Peer {
	readonly session: string;
	quiet = false;
	#socket: WebSocketHandle;
	#rack: Rack;
	#seq = 0;
	#unacked = 0;
	#latest?: Frame;
	#pending = false;
	#version = 0;
	#upload?: { app?: Preview; cancel: AbortController; writing: boolean };
	#ac = new AbortController();
	#clock?: NodeJS.Timeout;
	#heard = Date.now();
	constructor(session: string, socket: WebSocketHandle, rack: Rack) {
		this.session = session;
		this.#socket = socket;
		this.#rack = rack;
	}
	alive() {
		return !this.#ac.signal.aborted && this.#socket.readyState === this.#socket.OPEN;
	}
	open() {
		const s = this.#socket;
		s.once("close", () => this.close());
		s.on("message", (chunk: Buffer | Buffer[] | ArrayBuffer, binary: boolean) => {
			if (!this.alive()) return;
			const buf = Array.isArray(chunk) ? Buffer.concat(chunk) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (binary) {
				const up = this.#upload;
				if (!up?.app || up.writing || !buf.length || buf.length > APK_CHUNK) {
					this.#cancelUpload();
					s.close(1008, "invalid upload");
					return;
				}
				this.#heard = Date.now();
				up.writing = true;
				const app = up.app;
				void this.#push(app, buf).catch((e) => {
					if (this.#upload === up && this.alive()) {
						this.#cancelUpload();
						this.tell({ kind: "error", fatal: true, message: explain(e) });
					}
				});
				return;
			}
			if (buf.length > 16384) {
				s.close(1009, "oversize");
				return;
			}
			let m: ClientMessage | undefined;
			try {
				m = parseClient(JSON.parse(buf.toString()));
			} catch {
				return;
			}
			if (!m) return;
			this.#heard = Date.now();
			const version = this.#version;
			const select =
				m.kind === "watch" || m.kind === "start" || m.kind === "stop" || m.kind === "leave" || m.kind === "apk";
			if (select) {
				this.#cancelUpload();
				this.quiet = m.kind === "leave" && m.quiet === true;
			}
			void this.#handle(m).catch((e) => {
				if (this.alive() && this.#version === (select ? version + 1 : version))
					this.tell({ kind: "error", message: explain(e), fatal: select && m.kind !== "stop" });
			});
		});
		this.#rack.add(this);
		this.#clock = setInterval(() => {
			if (Date.now() - this.#heard > 37000) {
				this.close();
				s.terminate();
			} else this.tell({ kind: "ping" });
		}, 12000);
	}
	close() {
		if (this.#ac.signal.aborted) return;
		this.#ac.abort();
		this.#cancelUpload();
		clearInterval(this.#clock);
		this.#latest = undefined;
		this.#rack.remove(this);
	}
	#writable() {
		if (!this.alive()) return false;
		if (this.#socket.bufferedAmount < 6 * 1024 * 1024) return true;
		this.#socket.terminate();
		return false;
	}
	tell(m: ServerMessage) {
		if (!this.#writable()) return;
		this.#socket.send(JSON.stringify(m));
	}
	draw(f: Frame) {
		if (!this.alive()) return;
		if (this.#unacked) {
			this.#latest = f;
			return;
		}
		this.#unacked = this.#binary(f.png ? PNG : JPEG, f);
	}
	#binary(kind: number, frame: Frame) {
		if (!this.#writable()) return 0;
		const data = Buffer.allocUnsafe(HEADER + frame.bytes.length);
		data[0] = kind;
		data[1] = frame.rotation;
		data.writeUInt32BE(++this.#seq, 2);
		frame.bytes.copy(data, HEADER);
		this.#socket.send(data, { binary: true });
		return this.#seq;
	}
	#cancelUpload() {
		const up = this.#upload;
		this.#upload = undefined;
		up?.cancel.abort();
	}
	async #push(app: Preview, buf: Buffer) {
		const up = this.#upload;
		if (!up || up.app !== app) throw new Notice("APK 전송이 취소됐어요.");
		const offset = await app.chunk(buf);
		if (this.#upload !== up || !this.alive()) return;
		this.tell({ kind: "upload", offset });
		if (!app.writer.complete) {
			up.writing = false;
			return;
		}
		const id = await this.#rack.preview(app);
		if (this.#upload !== up || !this.alive()) {
			await app.close();
			return;
		}
		this.#upload = undefined;
		this.tell({ kind: "ready", id });
		await this.#rack.watch(this, id);
	}
	async #handle(m: ClientMessage) {
		const rack = this.#rack;
		switch (m.kind) {
			case "pong":
				return;
			case "ack": {
				if (m.seq !== this.#unacked) return;
				this.#unacked = 0;
				const last = this.#latest;
				this.#latest = undefined;
				if (last) this.draw(last);
				return;
			}
			case "list":
				await rack.refresh();
				if (this.alive()) rack.list(this);
				return;
			case "apk": {
				this.#version++;
				this.#latest = undefined;
				this.#unacked = 0;
				rack.leave(this);
				const cancel = new AbortController();
				this.#upload = { cancel, writing: false };
				try {
					const app = await rack.prepare(
						this.session,
						{ name: m.name, size: m.size, webView: m.webView },
						cancel.signal,
					);
					if (cancel.signal.aborted || this.#upload?.cancel !== cancel || !this.alive()) {
						await app.close();
						return;
					}
					this.#upload.app = app;
					void app.ended.then(() => {
						if (this.#upload?.app === app && !this.#upload.writing) {
							this.#cancelUpload();
							this.tell({
								kind: "error",
								message: "APK 전송 시간이 지났어요. 파일을 다시 선택해 주세요.",
								fatal: true,
							});
						}
					});
					this.tell({ kind: "upload", offset: 0 });
				} catch (e) {
					if (this.#upload?.cancel === cancel) this.#cancelUpload();
					throw e;
				}
				return;
			}
			case "start":
			case "watch":
			case "leave": {
				const version = ++this.#version;
				this.#latest = undefined;
				this.#unacked = 0;
				rack.leave(this);
				if (m.kind === "leave") return;
				const id = m.kind === "start" ? await rack.start(m.id, m.mode) : m.id;
				if (version !== this.#version || !this.alive()) return;
				if (m.kind === "start") this.tell({ kind: "ready", id });
				await rack.watch(this, id);
				return;
			}
			case "stop":
				this.#version++;
				await rack.stop(m.id, this);
				this.#latest = undefined;
				this.#unacked = 0;
				return;
			case "control":
				rack.control(this, m.on);
				return;
			case "input":
				await rack.act(this, m.gesture);
				return;
			case "capture": {
				if (this.#pending) return;
				this.#pending = true;
				const version = this.#version;
				try {
					const frame = await rack.capture(this, this.#ac.signal);
					if (version === this.#version) this.#binary(SCREENSHOT, frame);
				} finally {
					this.#pending = false;
				}
			}
		}
	}
}
