// A small client of the LOCAL Android EmulatorController service,
// with the types in $ANDROID_HOME/emulator/lib/emulator_controller.proto. Never
// listen on a port or send discovery credentials to Pi's browser.

import { lstat, readFile } from "node:fs/promises";
import { type ClientHttp2Session, connect } from "node:http2";
import { Notice, type Unit, user } from "./machine.ts";

export function field(id: number, n: number): number[] {
	const b = [id << 3];
	let value = n >>> 0;
	while (value >= 128) {
		b.push((value & 127) | 128);
		value >>>= 7;
	}
	b.push(value);
	return b;
}
export function bytes(id: number, data: readonly number[]): number[] {
	const length = field(id, data.length);
	length[0] |= 2;
	return [...length, ...data];
}
type Value = Buffer | number;
export function fields(data: Buffer): Map<number, Value> {
	let i = 0;
	function number() {
		let n = 0;
		for (let shift = 0; shift < 70 && i < data.length; shift += 7) {
			const c = data[i++];
			if (shift < 32) n |= (c & 127) << shift;
			if (!(c & 128)) return n >>> 0;
		}
		throw new Error("varint");
	}
	const out = new Map<number, Value>();
	while (i < data.length) {
		const code = number(),
			id = code >>> 3;
		switch (code & 7) {
			case 0:
				out.set(id, number());
				break;
			case 1:
				i += 8;
				break;
			case 2: {
				const n = number();
				out.set(id, data.subarray(i, i + n));
				i += n;
				break;
			}
			case 5:
				i += 4;
				break;
			default:
				throw new Error("unsupported wire type");
		}
		if (i > data.length) throw new Error("truncated field");
	}
	return out;
}
export type Shape = { width: number; height: number; rotation: number };
export function shape(message: Buffer): Shape {
	const fmt = fields(message).get(1);
	if (!Buffer.isBuffer(fmt)) throw new Error("image");
	const f = fields(fmt),
		r = f.get(2);
	const rotation = Buffer.isBuffer(r) ? (fields(r).get(1) ?? 0) : 0;
	const width = f.get(3) ?? 0,
		height = f.get(4) ?? 0;
	if (
		typeof rotation !== "number" ||
		rotation > 3 ||
		typeof width !== "number" ||
		typeof height !== "number" ||
		width > 4096 ||
		height > 4096 ||
		width * height > 2048 * 2048
	)
		throw new Error("bounds");
	return { width, height, rotation };
}

export async function connection(unit: Unit, signal: AbortSignal) {
	const endpoint = unit.android;
	if (!endpoint) throw new Notice("실행 중인 에뮬레이터가 없어요.");
	const stat = await lstat(endpoint.file);
	if (stat.uid !== user || !stat.isFile() || stat.size > 64 * 1024) throw new Error("discovery");
	const ini = await readFile(endpoint.file, "utf8");
	const prop = (k: string) =>
		ini
			.split(/\r?\n/)
			.find((line) => line.startsWith(`${k}=`))
			?.slice(k.length + 1)
			.trim();
	const port = Number(prop("grpc.port")),
		token = prop("grpc.token");
	if (
		prop("avd.name") !== unit.key ||
		`emulator-${prop("port.serial")}` !== endpoint.serial ||
		!Number.isInteger(port) ||
		port < 1024 ||
		port > 65535 ||
		!token
	)
		throw new Error("unavailable");
	signal.throwIfAborted();
	return new Controller(port, token, signal);
}

export class Controller {
	#http: ClientHttp2Session;
	#token: string;
	constructor(port: number, token: string, signal: AbortSignal) {
		this.#http = connect(`http://127.0.0.1:${port}`);
		this.#token = token;
		const close = () => this.#http.destroy();
		this.#http.on("error", close);
		signal.addEventListener("abort", close, { once: true });
		this.#http.on("close", () => signal.removeEventListener("abort", close));
	}
	call(
		method: "streamScreenshot" | "sendTouch" | "setClipboard" | "getVmState" | "setVmState",
		message: number[],
		onData?: (data: Buffer) => void,
	): Promise<void> {
		return new Promise((resolve, reject) => {
			const stream = this.#http.request({
				":method": "POST",
				":path": `/android.emulation.control.EmulatorController/${method}`,
				"content-type": "application/grpc",
				te: "trailers",
				authorization: `Bearer ${this.#token}`,
			});
			let pending = Buffer.alloc(0),
				status = -1;
			const fail = () => {
				reject(new Error("emulator rpc"));
				stream.close();
			};
			stream.on("response", (h) => {
				if (h[":status"] !== 200) fail();
				if (h["grpc-status"] != null) status = Number(h["grpc-status"]);
			});
			stream.on("trailers", (h) => {
				status = Number(h["grpc-status"]);
			});
			stream.on("data", (piece: Buffer) => {
				if (!onData) return;
				try {
					pending = pending.length ? Buffer.concat([pending, piece]) : (piece as Buffer<ArrayBuffer>);
					while (pending.length >= 5) {
						const size = pending.readUInt32BE(1);
						if (size > 4096 || pending[0] !== 0) {
							fail();
							return;
						}
						if (pending.length < 5 + size) return;
						onData(pending.subarray(5, 5 + size));
						pending = pending.subarray(5 + size);
					}
				} catch {
					fail();
				}
			});
			if (method !== "streamScreenshot") stream.setTimeout(1500, fail);
			stream.on("error", fail);
			stream.on("close", () => {
				if (status === 0) resolve();
				else reject(new Error("emulator rpc stopped"));
			});
			const envelope = Buffer.alloc(5 + message.length);
			envelope.writeUInt32BE(message.length, 1);
			envelope.set(message, 5);
			stream.end(envelope);
		});
	}
	// SDK VmRunState.state, field 1. Do not send snapshot, reset, or
	// shutdown commands. Only RUNNING (1) and PAUSED (3) are writable here.
	async vmState() {
		let state = 0;
		await this.call("getVmState", [], (packet) => {
			const n = fields(packet).get(1);
			if (typeof n === "number") state = n;
		});
		return state;
	}
	vmPaused(paused: boolean) {
		return this.call("setVmState", field(1, paused ? 3 : 1));
	}
	screen(handle: string, edge: number, onFrame: (s: Shape) => void) {
		const transport = [...field(1, 1), ...bytes(2, [...Buffer.from(handle)])];
		return this.call(
			"streamScreenshot",
			[...field(1, 1), ...field(3, edge), ...field(4, edge), ...bytes(6, transport)],
			(data) => onFrame(shape(data)),
		);
	}
	touch(x: number, y: number, down: boolean) {
		// Display touch coordinates are in the device's unrotated pixel space.
		return this.call(
			"sendTouch",
			bytes(1, [...field(1, x), ...field(2, y), ...field(3, 1), ...field(4, down ? 1 : 0)]),
		);
	}
}
