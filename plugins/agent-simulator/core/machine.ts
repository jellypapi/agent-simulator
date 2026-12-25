import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { Preview } from "./apk.ts";
import type { Device, Platform } from "./wire.ts";

export const HOME = process.env.RUAH_SIMULATOR_HOME || homedir();
export const BIN = join(HOME, ".local/share/pi-roam-simulator");
export const BAG = join(BIN, "baguette-0.6.1/Baguette");
export const SLIM = join(BIN, "simslim-0.19.0");
export const ENCODE = join(BIN, "encode");
export const APK_HOST = join(BIN, "apk-host");
export const APKSIM = join(BIN, "apksim-0.105.0", "apksim");
export const XCRUN = "/usr/bin/xcrun";
const SDK = process.env.ANDROID_HOME || join(HOME, "Library/Android/sdk");
export const EMULATOR = join(SDK, "emulator/emulator");
export const ADB = join(SDK, "platform-tools/adb");
export const RUNNING = join(HOME, "Library/Caches/TemporaryItems/avd/running");
export const AVD_HOME = process.env.ANDROID_AVD_HOME || join(HOME, ".android/avd");
export const user = userInfo().uid;

// Do not pass the Pi server's secrets to a child process. Use absolute paths.
export const childEnv: NodeJS.ProcessEnv = {
	HOME,
	USER: userInfo().username,
	LOGNAME: userInfo().username,
	LANG: "en_US.UTF-8",
	PATH: `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:${SDK}/platform-tools:${SDK}/emulator`,
	ANDROID_HOME: SDK,
	ANDROID_SDK_ROOT: SDK,
	ANDROID_AVD_HOME: AVD_HOME,
	TMPDIR: process.env.TMPDIR,
	DEVELOPER_DIR: process.env.DEVELOPER_DIR,
};
export type Unit = {
	id: string;
	name: string;
	platform: Platform;
	runtime: string;
	key: string;
	mode: Device["mode"];
	preview?: Preview;
	on: boolean;
	booting: boolean;
	ios?: { type: string; runtime: string };
	android?: { pid: number; serial: string; file: string };
};
export type Frame = { bytes: Buffer; rotation: number; png?: boolean };
export class Notice extends Error {}
export function explain(error: unknown) {
	return error instanceof Notice ? error.message : "기기 응답이 없어요. 상태를 확인하고 다시 연결해 주세요.";
}
export function run(
	file: string,
	args: readonly string[],
	timeout = 7000,
	signal?: AbortSignal,
	input?: string,
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			file,
			args,
			{
				cwd: HOME,
				env: childEnv,
				encoding: "buffer",
				timeout,
				signal,
				maxBuffer: 24 * 1024 * 1024,
				killSignal: "SIGKILL",
			},
			(err, out) => {
				// Node errors contain argv and stderr. Never forward them to the host.
				if (err) reject(new Error("Device command failed"));
				else resolve(out);
			},
		);
		child.stdin?.on("error", () => {}).end(input);
	});
}
export async function text(file: string, args: readonly string[], timeout?: number, signal?: AbortSignal) {
	return (await run(file, args, timeout, signal)).toString().trim();
}
export const sim = (args: string[], timeout?: number, signal?: AbortSignal) =>
	text(XCRUN, ["simctl", ...args], timeout, signal);
export const adb = (unit: Unit, args: string[], timeout?: number, signal?: AbortSignal) => {
	if (!unit.android) throw new Notice("에뮬레이터가 꺼져 있어요.");
	return text(ADB, ["-s", unit.android.serial, ...args], timeout, signal);
};
export async function screenshot(unit: Unit, signal?: AbortSignal) {
	if (unit.preview) return unit.preview.screenshot(signal);
	const data = unit.android
		? await run(ADB, ["-s", unit.android.serial, "exec-out", "screencap", "-p"], 8000, signal)
		: await run(BAG, ["screenshot", "--udid", unit.key, "--format", "png"], 8000, signal);
	if (data.length < 32 || data.readUInt32BE(0) !== 0x89504e47) throw new Notice("화면을 캡처하지 못했어요.");
	return data;
}
// No polling or resident daemon. The helper sleeps in read(2) on a private
// pipe. If Pi is force-quit, EOF makes it recheck the birth identity.
export function guard(pid: number, target: string, start = "0") {
	const watch = spawn(join(BIN, "footprint"), ["--guard", String(pid), target, start], {
		env: childEnv,
		cwd: HOME,
		stdio: ["pipe", "ignore", "ignore"],
	});
	watch.on("error", () => {});
	watch.stdin.on("error", () => {});
	watch.unref();
	return () => {
		if (watch.stdin.writable) watch.stdin.end("x");
	};
}
export function child(
	file: string,
	args: string[],
	signal: AbortSignal,
	onFault: () => void,
): ChildProcessWithoutNullStreams {
	signal.throwIfAborted();
	const proc = spawn(file, args, { cwd: HOME, env: childEnv, stdio: "pipe" });
	if (file === BAG && args[0] === "stream" && proc.pid) proc.once("close", guard(proc.pid, "stream"));
	proc.stderr.resume(); // May contain diagnostic device paths. Don't log it.
	const fail = () => {
		if (!signal.aborted) onFault();
	};
	proc.on("error", fail);
	proc.stdin.on("error", fail);
	proc.stdout.on("error", fail);
	const stop = () => {
		proc.stdin.end();
		const graceful = setTimeout(
			() => {
				if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGTERM");
			},
			file === ENCODE ? 350 : 20,
		);
		const force = setTimeout(() => {
			if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGKILL");
		}, 1600);
		graceful.unref();
		force.unref();
		proc.once("close", () => {
			clearTimeout(graceful);
			clearTimeout(force);
		});
	};
	signal.addEventListener("abort", stop, { once: true });
	proc.once("close", () => {
		signal.removeEventListener("abort", stop);
		fail();
	});
	return proc;
}
export function checkTools() {
	return [
		...(!existsSync(BAG) ? ["Baguette"] : []),
		...(!existsSync(SLIM) ? ["SimSlim"] : []),
		...(!existsSync(EMULATOR) || !existsSync(ADB) ? ["Android SDK"] : []),
		...(!existsSync(ENCODE) ? ["JPEG"] : []),
		...(!existsSync(APK_HOST) || !existsSync(APKSIM) ? ["apksim"] : []),
	];
}
