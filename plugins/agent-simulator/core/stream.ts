import { connection, type Shape } from "./grpc.ts";
import { BAG, child, ENCODE, type Frame, Notice, screenshot, type Unit } from "./machine.ts";

const LIMIT = 8 * 1024 * 1024;
const divider = Buffer.from("\r\n\r\n");
// Consume by byte length. An image can contain the multipart boundary or the
// whole stream header; neither is a delimiter inside the payload.
export class MJPEG {
	#chunks: Buffer[] = [];
	#used = 0;
	#size = 0;
	#head = Buffer.alloc(0);
	feed(data: Buffer, show: (jpeg: Buffer) => void) {
		let offset = 0;
		while (offset < data.length) {
			if (!this.#size) {
				const cap = Math.min(2048 - this.#head.length, data.length - offset);
				const slice = Buffer.concat([this.#head, data.subarray(offset, offset + cap)]);
				const end = slice.indexOf(divider);
				if (end < 0) {
					if (slice.length === 2048) throw new Error("multipart header");
					this.#head = slice;
					return;
				}
				offset += end + 4 - this.#head.length;
				this.#head = Buffer.alloc(0);
				const header = slice.toString("ascii", 0, end);
				if (header.startsWith("HTTP/1.1 200")) continue;
				const len = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);
				if (!(len > 0 && len <= LIMIT)) throw new Error("multipart length");
				this.#size = len;
			}
			const part = data.subarray(offset, offset + this.#size - this.#used);
			this.#chunks.push(part);
			this.#used += part.length;
			offset += part.length;
			if (this.#size === this.#used) {
				const jpeg = Buffer.concat(this.#chunks, this.#size);
				this.#used = this.#size = 0;
				this.#chunks = [];
				if (jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) throw new Error("bad frame");
				show(jpeg);
			}
		}
	}
}

type Show = (f: Frame) => void;
// Event-driven both ends. Only the most recent unencoded Android notification
// survives while the encoder is busy. A final still is not lost to a rate limit.
export class Feed {
	#ac = new AbortController();
	#quality: (fps: number) => void = () => {};
	#fps = 12;
	#first?: NodeJS.Timeout;
	#rotation = 0;
	#last?: Frame;
	#show: Show;
	#fail: (why: Notice) => void;
	#slow = false;
	get slow() {
		return this.#slow;
	}
	get rotation() {
		return this.#rotation;
	}
	get last() {
		return this.#last;
	}
	#unit: Unit;
	constructor(unit: Unit, show: Show, fail: (why: Notice) => void) {
		this.#unit = unit;
		this.#show = show;
		this.#fail = fail;
	}
	setRotation(value: number) {
		this.#rotation = value;
		if (this.#last && !this.#last.png && value !== this.#last.rotation) {
			this.#last = { ...this.#last, rotation: value };
			this.#show(this.#last);
		}
	}
	#publish(bytes: Buffer, png = false) {
		if (this.#ac.signal.aborted) return;
		clearTimeout(this.#first);
		if (this.#last?.bytes.equals(bytes)) return;
		this.#last = { bytes, rotation: png ? 0 : this.#rotation, png };
		this.#show(this.#last);
	}
	close() {
		this.#ac.abort();
		this.#last = undefined;
		clearTimeout(this.#first);
	}
	tune(interacting: boolean) {
		const fps = interacting ? 30 : 12;
		if (fps !== this.#fps) {
			this.#fps = fps;
			this.#quality(fps);
		}
	}
	start() {
		const unit = this.#unit;
		const controller = this.#ac;
		const failed = () => {
			if (controller.signal.aborted) return;
			this.#fail(
				new Notice(
					unit.platform === "ios"
						? "화면을 열지 못했어요. iPhone이 켜져 있는지 확인해 주세요."
						: "화면을 열지 못했어요. Android 부팅이 끝나면 다시 연결해 주세요.",
				),
			);
		};
		this.#first = setTimeout(failed, 12000);
		if (unit.platform === "ios") {
			const proc = child(
				BAG,
				[
					"stream",
					"--udid",
					unit.key,
					"--format",
					"mjpeg",
					"--fps",
					String(this.#fps),
					"--scale",
					"2",
					"--quality",
					"0.78",
				],
				controller.signal,
				failed,
			);
			const parser = new MJPEG();
			proc.stdout.on("data", (data: Buffer) => {
				if (controller.signal.aborted) return;
				try {
					parser.feed(data, (bytes) => this.#publish(bytes));
				} catch {
					failed();
				}
			});
			this.#quality = (fps) => {
				if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify({ cmd: "set_fps", fps })}\n`);
			};
			return;
		}
		const fast = new AbortController();
		controller.signal.addEventListener("abort", () => fast.abort(), { once: true });
		const degrade = () => {
			if (controller.signal.aborted || fast.signal.aborted) return;
			fast.abort();
			this.#slow = true;
			const next = async () => {
				if (controller.signal.aborted) return;
				try {
					this.#publish(await screenshot(unit, controller.signal), true);
				} catch {
					failed();
					return;
				}
				if (!controller.signal.aborted) setTimeout(() => void next(), 900).unref();
			};
			void next();
		};
		void this.#android(unit, fast.signal, degrade).catch(degrade);
	}
	async #android(unit: Unit, signal: AbortSignal, fail: () => void) {
		const control = await connection(unit, signal);
		const proc = child(ENCODE, [], signal, fail);
		let ready = false,
			busy = false;
		let buffer: Buffer = Buffer.alloc(0);
		let pending: Shape | undefined;
		let timer: NodeJS.Timeout | undefined;
		let then = 0;
		const send = () => {
			if (signal.aborted || busy || !pending || timer) return;
			const wait = then + 1000 / this.#fps - performance.now();
			if (wait > 1) {
				timer = setTimeout(() => {
					timer = undefined;
					send();
				}, wait);
				return;
			}
			if (!proc.stdin.writable) return;
			const { width, height } = pending;
			pending = undefined;
			busy = true;
			then = performance.now();
			proc.stdin.write(`${width} ${height} 81\n`);
		};
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
			},
			{ once: true },
		);
		proc.stdout.on("data", (chunk: Buffer) => {
			if (signal.aborted) return;
			buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
			if (!ready) {
				if (buffer.length > 64) return fail();
				if (!buffer.includes(10)) return;
				const handle = buffer.toString("ascii").trim();
				if (!/^\/rs[0-9a-f]{24}$/.test(handle)) return fail();
				ready = true;
				buffer = Buffer.alloc(0);
				void control
					.screen(handle, 1200, (geom) => {
						if (geom.width && geom.height) {
							pending = geom;
							send();
						}
					})
					.then(fail, fail);
				return;
			}
			if (buffer.length < 4) return;
			const length = buffer.readUInt32BE(0);
			if (length < 4 || length > LIMIT || buffer.length > length + 4) return fail();
			if (buffer.length < length + 4) return;
			if (buffer.readUInt16BE(4) !== 0xffd8) return fail();
			this.#publish(buffer.subarray(4));
			buffer = Buffer.alloc(0);
			busy = false;
			send();
		});
	}
}
