// Strictly single APKs, not bundles or paths supplied over the page socket.
// These checks reject broken/incompatible input early. They cannot determine
// trust. A caller still has to explicitly identify their own build.
import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { Notice, user } from "./machine.ts";
import { APK_CHUNK, APK_LIMIT, apkLabel } from "./wire.ts";

const invalid = () => new Notice("실행할 수 있는 단일 APK가 아니에요. 앱 전체를 담은 APK를 선택해 주세요.");
export async function localBuild(folder: string, path: string) {
	if (!isAbsolute(folder) || !apkLabel(basename(path)) || path.includes("\0")) throw invalid();
	const root = await realpath(folder);
	const src = await realpath(resolve(root, path)).catch(() => {
		throw new Notice("이 작업 폴더에서 APK를 찾지 못했어요.");
	});
	const rel = relative(root, src);
	if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel) || !apkLabel(basename(src)))
		throw new Notice("이 세션의 작업 폴더 안에서 직접 빌드한 APK만 열 수 있어요.");
	const file = await open(src, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.uid !== user || stat.nlink !== 1) throw invalid();
		validateSize(stat.size);
		return { file, name: basename(src), size: stat.size };
	} catch (e) {
		await file.close();
		throw e;
	}
}
export function validateSize(size: number) {
	if (!Number.isSafeInteger(size) || size <= 0) throw invalid();
	if (size > APK_LIMIT) throw new Notice("APK는 512MiB까지 열 수 있어요.");
}
async function exact(file: FileHandle, bytes: number, pos: number) {
	if (pos < 0 || bytes < 0) throw invalid();
	const buffer = Buffer.allocUnsafe(bytes);
	let offset = 0;
	while (offset < bytes) {
		const { bytesRead } = await file.read(buffer, offset, bytes - offset, pos + offset);
		if (!bytesRead) throw invalid();
		offset += bytesRead;
	}
	return buffer;
}
// The runtime owns its output directory. Reject links and pipes, and read
// exactly the bounded number of bytes checked even if a file later grows.
export async function runtimeFile(path: string, min: number, max: number) {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== user || stat.size < min || stat.size > max)
			throw new Notice("미리보기 응답을 읽지 못했어요.");
		return await exact(file, stat.size, 0);
	} finally {
		await file.close();
	}
}
// Read the bounded central directory, never extract untrusted archive members.
export async function checkApk(path: string) {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		validateSize(stat.size);
		if (!stat.isFile() || stat.size < 64 || (await exact(file, 4, 0)).readUInt32LE() !== 0x04034b50) throw invalid();
		const len = Math.min(stat.size, 65557);
		const tail = await exact(file, len, stat.size - len);
		let end = tail.length - 22;
		for (; end >= 0; end--)
			if (tail.readUInt32LE(end) === 0x06054b50 && end + 22 + tail.readUInt16LE(end + 20) === len) break;
		if (end < 0 || tail.readUInt32LE(end + 4) !== 0) throw invalid();
		const entries = tail.readUInt16LE(end + 10),
			size = tail.readUInt32LE(end + 12),
			index = tail.readUInt32LE(end + 16);
		if (
			!entries ||
			entries === 65535 ||
			entries !== tail.readUInt16LE(end + 8) ||
			size > 12 * 1024 * 1024 ||
			index + size !== stat.size - len + end
		)
			throw invalid();
		const table = await exact(file, size, index);
		let at = 0,
			inflated = 0,
			manifest = false,
			dex = false,
			native = false,
			arm = false;
		for (let i = 0; i < entries; i++) {
			if (at + 46 > size || table.readUInt32LE(at) !== 0x02014b50) throw invalid();
			const n = table.readUInt16LE(at + 28);
			const next = at + 46 + n + table.readUInt16LE(at + 30) + table.readUInt16LE(at + 32);
			const start = table.readUInt32LE(at + 42);
			if (next > size || !n || start + 30 + table.readUInt32LE(at + 20) > index) throw invalid();
			const name = table.toString("utf8", at + 46, at + 46 + n);
			if (
				name.startsWith("/") ||
				name.includes("\\") ||
				name.includes("\0") ||
				name.split("/").includes("..") ||
				table.readUInt16LE(at + 8) & 1
			)
				throw invalid();
			inflated += table.readUInt32LE(at + 24);
			if (inflated > 2 * 1024 ** 3) throw invalid();
			if (name === "AndroidManifest.xml") {
				if (manifest) throw invalid();
				manifest = true;
			}
			if (name === "classes.dex") {
				if (dex) throw invalid();
				dex = true;
			}
			if (/^lib\/[^/]+\/[^/]+\.so$/.test(name)) {
				native = true;
				if (name.startsWith("lib/arm64-v8a/")) arm = true;
			}
			at = next;
		}
		if (at !== size || !manifest || !dex) throw invalid();
		if (native && !arm)
			throw new Notice(
				"이 APK에는 맥에서 실행할 arm64-v8a 라이브러리가 없어요. ARM64 또는 범용 APK를 선택해 주세요.",
			);
	} finally {
		await file.close();
	}
}
export class ApkWriter {
	#file: FileHandle;
	#size: number;
	#offset = 0;
	#busy = false;
	constructor(file: FileHandle, size: number) {
		validateSize(size);
		this.#file = file;
		this.#size = size;
	}
	get offset() {
		return this.#offset;
	}
	get complete() {
		return this.#offset === this.#size;
	}
	async append(buf: Buffer) {
		if (this.#busy || this.complete || buf.length !== Math.min(APK_CHUNK, this.#size - this.#offset)) throw invalid();
		this.#busy = true;
		try {
			if (!this.#offset && (buf.length < 4 || buf.readUInt32LE() !== 0x04034b50)) throw invalid();
			await this.#file.writeFile(buf);
			this.#offset += buf.length;
		} finally {
			this.#busy = false;
		}
	}
	async copy(file: FileHandle, signal: AbortSignal) {
		while (!this.complete) {
			signal.throwIfAborted();
			await this.append(await exact(file, Math.min(APK_CHUNK, this.#size - this.#offset), this.#offset));
		}
	}
	async close() {
		await this.#file.close();
	}
}
