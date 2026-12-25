// Session-private, single-app previews. An APK is executable code on this Mac:
// allow only a deliberate choice of an own build. Do not run arbitrary paths,
// infer trust from its extension, load user defaults, or connect the app to adb.
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { open, statfs, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { ApkWriter, checkApk, localBuild, runtimeFile, validateSize } from "./apk-files.ts";
import { apkCommand, Channel } from "./apk-protocol.ts";
import { claimPreview } from "./lease.ts";
import { APK_HOST, APKSIM, childEnv, HOME, Notice, text, type Unit } from "./machine.ts";
import { apkLabel, type Gesture } from "./wire.ts";

const active = new Map<string, Preview>();
type Host = ChildProcessByStdio<Writable, Readable, null>;
const failed = () => new Notice("이 APK를 열지 못했어요. 호환되는 자체 빌드인지 확인하거나 기기에서 검증해 주세요.");
const safeEnv = {
	...childEnv,
	// Neither profile starts a beam service or a standby. No inherited
	// APKSIM_* / JAVA_* flags may override the bundled macOS sandbox.
	APKSIM_NO_PIN: "1",
	APKSIM_STANDBY: "0",
	APKSIM_NO_TRAIN: "1",
	APKSIM_APK_AOT: "0",
	APKSIM_NO_CORE: "1",
	APKSIM_CANVAS_PREVIEW: "0",
	APKSIM_NO_DEFAULTS: "1",
};

export class Preview {
	readonly session: string;
	readonly name: string;
	readonly webView: boolean;
	readonly id = `apk:${randomUUID()}`;
	readonly ended: Promise<void>;
	readonly #host: Host;
	readonly #end = new AbortController();
	readonly #lines: AsyncIterator<string>;
	readonly #auth = randomBytes(32).toString("hex");
	#dir = "";
	#pid = 0;
	#port = 0;
	#lane?: Channel;
	#width = 1080;
	#height = 2400;
	#handler?: () => void;
	#writer?: ApkWriter;
	#serial: Promise<void> = Promise.resolve();
	#stopping?: Promise<void>;
	#timeout?: NodeJS.Timeout;
	#detach?: () => void;
	#ready = false;
	memory?: number;

	private constructor(session: string, name: string, webView: boolean) {
		this.session = session;
		this.name = name;
		this.webView = webView;
		// Default: no WebView, home reads or local services. The documented
		// WebKit provider requires the normal local apksim sandbox; opt in
		// per build only. Both use --no-network and --no-autofill.
		const env = webView ? safeEnv : { ...safeEnv, APKSIM_BEAM_SANDBOX: "1" };
		const host = spawn(APK_HOST, [APKSIM], { env, cwd: HOME, stdio: ["pipe", "pipe", "ignore"] });
		this.#host = host;
		this.#lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
		this.ended = new Promise<void>((resolve) => {
			host.once("close", () => {
				this.#end.abort();
				this.#detach?.();
				this.#lane?.close();
				clearTimeout(this.#timeout);
				void this.#writer?.close().catch(() => {});
				active.delete(session);
				resolve();
				this.#handler?.();
			});
		});
		host.on("error", () => this.#end.abort());
		host.stdin.on("error", () => this.#end.abort());
		host.stdout.on("error", () => this.#end.abort());
	}
	static async prepare(session: string, name: string, size: number, signal: AbortSignal, webView = false) {
		signal.throwIfAborted();
		validateSize(size);
		if (!apkLabel(name)) throw failed();
		if (!existsSync(APK_HOST) || !existsSync(APKSIM))
			throw new Notice("미리보기 도구가 없어요. 맥에서 install-native.sh를 실행해 주세요.");
		// A rapid retry after Cancel can race the supervisor's short exit.
		const previous = active.get(session);
		if (previous?.closed) {
			await previous.ended;
			signal.throwIfAborted();
		}
		if (active.has(session)) throw new Notice("이 세션의 APK를 먼저 닫아 주세요.");
		const unlock = claimPreview();
		let app: Preview;
		try {
			app = new Preview(session, name, webView === true);
		} catch (error) {
			unlock();
			throw error;
		}
		void app.ended.then(unlock);
		active.set(session, app);
		const cancel = () => void app.close();
		signal.addEventListener("abort", cancel, { once: true });
		app.#detach = () => signal.removeEventListener("abort", cancel);
		try {
			app.#arm(8000);
			const line = await app.#lines.next();
			if (line.done || !line.value.startsWith("/") || !/^roam-apk-[a-zA-Z0-9]{6}$/.test(basename(line.value)))
				throw failed();
			app.#dir = line.value;
			const space = await statfs(app.#dir);
			if (space.bavail * space.bsize < size + 1024 ** 3) throw new Notice("맥에 미리보기용 여유 공간이 부족해요.");
			app.#writer = new ApkWriter(await open(app.#file, "wx", 0o600), size);
			app.#end.signal.throwIfAborted();
			app.#arm(45000);
			return app;
		} catch (e) {
			await app.close();
			throw e;
		}
	}
	static async fromPath(session: string, folder: string, path: string, signal: AbortSignal, webView = false) {
		const { file, name, size } = await localBuild(folder, path);
		try {
			const app = await Preview.prepare(session, name, size, signal, webView);
			try {
				await app.writer.copy(file, signal);
				return app;
			} catch (e) {
				await app.close();
				throw e;
			}
		} finally {
			await file.close();
		}
	}
	get writer() {
		if (!this.#writer || this.closed) throw failed();
		return this.#writer;
	}
	get #file() {
		return join(this.#dir, "app.apk");
	}
	get closed() {
		return this.#end.signal.aborted;
	}
	#arm(ms: number) {
		clearTimeout(this.#timeout);
		this.#timeout = setTimeout(() => void this.close(), ms);
	}
	async chunk(data: Buffer) {
		this.#arm(45000);
		await this.writer.append(data);
		return this.writer.offset;
	}
	async #supply(signal: AbortSignal) {
		const fifo = join(this.#dir, "auth");
		for (;;) {
			signal.throwIfAborted();
			const file = await open(fifo, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(
				(e: NodeJS.ErrnoException) => {
					if (e.code !== "ENXIO" && e.code !== "EINTR") throw failed();
				},
			);
			if (file) {
				try {
					if (!(await file.stat()).isFIFO()) throw failed();
					await file.writeFile(this.#auth);
				} finally {
					await file.close();
				}
				return;
			}
			await delay(40, undefined, { signal });
		}
	}
	async measure() {
		if (!this.#host.pid || !this.#pid || this.closed) throw failed();
		const bytes = Number(
			await text(
				APK_HOST,
				["--sample", String(this.#host.pid), String(this.#pid), String(this.#port)],
				2000,
				this.#end.signal,
			),
		);
		if (!Number.isSafeInteger(bytes) || bytes <= 0) throw failed();
		this.memory = bytes;
	}
	async channel(signal: AbortSignal) {
		await this.measure();
		const conn = new Channel(this.#port, AbortSignal.any([signal, this.#end.signal]));
		try {
			if ((await conn.ask(`auth ${this.#auth}`)) !== "ok") throw failed();
			return conn;
		} catch (e) {
			conn.close();
			throw e;
		}
	}
	async launch(onExit: () => void): Promise<Unit> {
		if (this.#ready || !this.writer.complete) throw failed();
		this.#arm(35000);
		try {
			await this.writer.close();
			this.#writer = undefined;
			await checkApk(this.#file);
			const signal = this.#end.signal;
			signal.throwIfAborted();
			this.#host.stdin.write("go\n");
			const line = await this.#lines.next();
			if (line.done || !/^\d+$/.test(line.value)) throw failed();
			this.#pid = Number(line.value);
			if (this.#pid < 2) throw failed();
			await this.#supply(signal);
			const info = join(this.#dir, "state", "tmp", String(this.#pid), "control.port");
			for (;;) {
				signal.throwIfAborted();
				const port = Number(await runtimeFile(info, 1, 8).catch(() => ""));
				if (Number.isInteger(port) && port > 1024 && port <= 65535) {
					this.#port = port;
					break;
				}
				await delay(35, undefined, { signal });
			}
			await unlink(join(this.#dir, "auth")).catch(() => {});
			const lane = await this.channel(signal);
			this.#lane = lane;
			const answer = await lane.ask("checked maxfps 12", 18000);
			if (!answer.startsWith("ok")) throw failed();
			signal.throwIfAborted();
			this.#handler = onExit;
			this.#ready = true;
			this.#detach?.();
			clearTimeout(this.#timeout);
			return {
				id: this.id,
				platform: "android",
				key: this.id,
				name: this.name,
				runtime: this.webView ? "APK 미리보기 · WebKit" : "APK 미리보기 · WebView 꺼짐",
				mode: "preview",
				on: true,
				booting: false,
				preview: this,
			};
		} catch (e) {
			await this.close();
			throw e instanceof Notice ? e : failed();
		}
	}
	geometry(width: number, height: number) {
		if (width < 1 || height < 1 || width > 4096 || height > 4096) throw failed();
		this.#width = width;
		this.#height = height;
	}
	async #request(line: string, signal?: AbortSignal) {
		const send = this.#serial.then(async () => {
			signal?.throwIfAborted();
			if (!this.#lane || this.closed) throw failed();
			const reply = await this.#lane.ask(`checked ${line}`);
			if (!reply.startsWith("ok")) throw new Notice("앱 미리보기에서 이 동작을 처리할 수 없어요.");
		});
		this.#serial = send.catch(() => {});
		return send;
	}
	limit(fps: number) {
		if (!this.closed) void this.#request(`maxfps ${fps}`).catch(() => {});
	}
	async screenshot(signal?: AbortSignal) {
		const path = join(this.#dir, "state", "tmp", String(this.#pid), `shot-${randomUUID()}.png`);
		try {
			await this.#request(`shot ${path}`, signal);
			signal?.throwIfAborted();
			const data = await runtimeFile(path, 33, 16 * 1024 ** 2);
			signal?.throwIfAborted();
			if (
				data.readUInt32BE(0) !== 0x89504e47 ||
				data.readUInt32BE(4) !== 0x0d0a1a0a ||
				data.readUInt32BE(8) !== 13 ||
				data.readUInt32BE(12) !== 0x49484452
			)
				throw failed();
			this.geometry(data.readUInt32BE(16), data.readUInt32BE(20));
			return data;
		} finally {
			await unlink(path).catch(() => {});
		}
	}
	async send(g: Gesture, key: string | undefined, signal: AbortSignal) {
		const line = apkCommand(g, key, this.#width, this.#height);
		await this.#request(line, signal);
		if (g.kind === "button" && g.key === "rotate") {
			// A visible feed already tracks the exact post-rotation dimensions.
			await delay(220, undefined, { signal });
			if ((line === "rotate landscape") === this.#height >= this.#width) await this.screenshot(signal);
		}
	}
	close() {
		if (!this.#stopping) {
			clearTimeout(this.#timeout);
			this.#end.abort();
			this.#detach?.();
			this.#lane?.close();
			this.#stopping = (async () => {
				await this.#writer?.close().catch(() => {});
				this.#host.stdin.end();
				await this.ended;
			})();
		}
		return this.#stopping;
	}
}
