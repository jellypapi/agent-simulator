// A private inherited pipe, not a web server. Encode one frame at a time;
// the window acknowledges display before receiving the latest replacement.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { BIN, childEnv, type Frame, HOME, Notice } from "../core/machine.ts";
import type { Peer, Rack } from "../core/rack.ts";
import { parseClient, REVIEW_MS, type ServerMessage } from "../core/wire.ts";

export class NativeView implements Peer {
	readonly session: string;
	readonly #id: string;
	readonly #rack: Rack;
	#proc?: ChildProcessWithoutNullStreams;
	#review?: NodeJS.Timeout;
	#waiting = false;
	#latest?: Frame;
	#controlled = false;
	quiet = true;
	constructor(session: string, rack: Rack, id: string) {
		this.session = session;
		this.#rack = rack;
		this.#id = id;
	}
	alive() {
		return !!this.#proc;
	}
	get controlled() {
		return this.#controlled;
	}
	async open() {
		const bin = join(BIN, "viewer");
		if (!existsSync(bin)) throw new Notice("Run bash build-encoder.sh on your Mac before requesting the viewer.");
		const proc = spawn(bin, [this.#id.split(":")[0]], { cwd: HOME, env: childEnv, stdio: "pipe" });
		this.#proc = proc;
		proc.stderr.resume();
		const ready = new Promise<void>((resolve, reject) => {
			const fail = () => reject(new Notice("The local simulator viewer could not start."));
			const timer = setTimeout(fail, 8000);
			const stopped = () => {
				clearTimeout(timer);
				fail();
				this.close();
			};
			proc.once("error", stopped);
			proc.once("close", stopped);
			proc.stdin.on("error", stopped);
			createInterface({ input: proc.stdout }).on("line", (line) => {
				if (!this.alive()) return;
				if (line === "ready") {
					clearTimeout(timer);
					resolve();
					return;
				}
				if (line === "painted") {
					this.#waiting = false;
					const pending = this.#latest;
					this.#latest = undefined;
					if (pending && !this.quiet) this.draw(pending);
					return;
				}
				if (line === "hidden") {
					this.quiet = true;
					this.#controlled = false;
					this.#latest = undefined;
					this.#rack.leave(this);
					return;
				}
				if (line === "visible") {
					this.quiet = false;
					void this.#watch().catch(() => this.close());
					return;
				}
				try {
					const message = parseClient(JSON.parse(line));
					if (!this.quiet && message?.kind === "control") this.#rack.control(this, message.on);
					if (!this.quiet && message?.kind === "input")
						void this.#rack.act(this, message.gesture).catch(() => this.#send(0, Buffer.from("error")));
				} catch {
					this.#send(0, Buffer.from("error"));
				}
			});
		});
		this.#rack.add(this);
		await ready;
	}
	async #watch() {
		await this.#rack.watch(this, this.#id);
	}
	tell(message: ServerMessage) {
		if (message.kind === "list") {
			const device = message.devices.find((d) => d.id === this.#id);
			if (!device || device.state !== "on") return this.close();
			if (device.agent === "mine" || this.#controlled) {
				clearTimeout(this.#review);
				this.#review = undefined;
			} else if (!this.#review) this.#review = setTimeout(() => this.close(), REVIEW_MS);
		} else if (message.kind === "status") {
			this.#controlled = message.driver === "me";
			this.#send(0, Buffer.from(message.driver));
			this.#rack.list(this);
		} else if ((message.kind === "ready" && !message.id) || (message.kind === "error" && message.fatal)) this.close();
	}
	#send(tag: number, payload: Buffer) {
		const child = this.#proc;
		if (!child) return;
		if (child.stdin.writableLength > 24 * 1024 * 1024 || payload.length > 24 * 1024 * 1024) return this.close();
		const header = Buffer.alloc(5);
		header[0] = tag;
		header.writeUInt32BE(payload.length, 1);
		child.stdin.cork();
		child.stdin.write(header);
		child.stdin.write(payload);
		child.stdin.uncork();
	}
	draw(frame: Frame) {
		if (this.quiet || !this.#proc) return;
		if (this.#waiting) {
			this.#latest = frame;
			return;
		}
		this.#waiting = true;
		this.#send(1 + (frame.rotation & 3), frame.bytes);
	}
	close() {
		if (!this.#proc) return;
		const proc = this.#proc;
		this.#proc = undefined;
		this.#controlled = false;
		this.#latest = undefined;
		clearTimeout(this.#review);
		this.#rack.remove(this);
		proc.stdin.end();
		const timer = setTimeout(() => {
			if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
		}, 1200);
		timer.unref();
	}
}
