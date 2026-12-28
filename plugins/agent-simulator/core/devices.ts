// Local simulators only. Inventory is cheap when closed: nothing lists devices
// without a viewer, an outstanding lease or an explicit request.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connection } from "./grpc.ts";
import { prepareNewPhone } from "./ios-surface.ts";
import {
	ADB,
	AVD_HOME,
	BIN,
	childEnv,
	EMULATOR,
	guard,
	Notice,
	RUNNING,
	SLIM,
	sim,
	text,
	type Unit,
	user,
} from "./machine.ts";
import { type Mode, supportsLightPhone, validId } from "./wire.ts";

const MARK = "Roam · ";
const UUID = /^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/i;
const metadata = join(BIN, "footprint");
type IOS = { udid: string; name: string; deviceTypeIdentifier: string; state: string };
function lightPath(id: string) {
	return join(BIN, `light-${id}`);
}
export async function iphones(): Promise<Unit[]> {
	const result: Unit[] = [];
	const data = JSON.parse(await sim(["list", "devices", "available", "--json"])) as { devices: Record<string, IOS[]> };
	for (const [runtime, items] of Object.entries(data.devices)) {
		if (!runtime.includes(".iOS-")) continue;
		for (const d of items) {
			if (!UUID.test(d.udid) || !d.deviceTypeIdentifier?.includes(".iPhone-")) continue;
			const light = d.name.startsWith(MARK) && existsSync(lightPath(d.udid));
			result.push({
				id: `ios:${d.udid}`,
				name: d.name,
				platform: "ios",
				runtime: runtime.split(".").pop()!.replace("-", " ").replaceAll("-", "."),
				key: d.udid,
				mode: light ? "light" : "standard",
				on: d.state === "Booted",
				booting: d.state === "Booting",
				ios: { runtime, type: d.deviceTypeIdentifier },
			});
		}
	}
	return result;
}
// Multiple instances of the same read-only AVD must not share a guessed
// serial. An official entry wins over supplemental process data for one PID.
export function registerAndroid(d: Unit, pid: number, port: number, file: string) {
	if (d.booting || d.android?.pid === pid) return;
	if (d.android || !Number.isInteger(port) || port <= 1024 || port >= 65535) {
		d.android = undefined;
		d.booting = true;
		d.on = false;
		return;
	}
	d.android = { file, pid, serial: `emulator-${port}` };
	d.on = true;
}
async function androids(): Promise<Unit[]> {
	const avds = new Map<string, Unit>();
	const add = (key: string) => {
		const u: Unit = {
			id: `android:${key}`,
			key,
			name: key,
			platform: "android",
			runtime: "Android",
			mode: "standard",
			on: false,
			booting: false,
		};
		avds.set(key, u);
		return u;
	};
	for (const ini of await readdir(AVD_HOME).catch(() => [] as string[])) {
		if (!ini.endsWith(".ini")) continue;
		const key = ini.slice(0, -4);
		if (!validId(`android:${key}`)) continue;
		const label = await readFile(join(AVD_HOME, ini), "utf8").catch(() => "");
		const api = /^target=android-(\d+)/m.exec(label)?.[1];
		const unit = add(key);
		if (api) unit.runtime = `API ${api}`;
	}
	for (const name of await readdir(RUNNING).catch(() => [] as string[])) {
		const pid = Number(/^pid_(\d+)\.ini$/.exec(name)?.[1]);
		if (!(pid > 1)) continue;
		const file = join(RUNNING, name);
		try {
			const st = await lstat(file);
			if (!st.isFile() || st.uid !== user || st.size > 65536) continue;
			process.kill(pid, 0);
			const ini = await readFile(file, "utf8");
			const key = /^avd\.name=(.+)$/m.exec(ini)?.[1]?.trim();
			const port = Number(/^port\.serial=(\d+)/m.exec(ini)?.[1]);
			if (!key || !validId(`android:${key}`) || !(port > 1024 && port <= 65535)) continue;
			registerAndroid(avds.get(key) ?? add(key), pid, port, file);
		} catch {
			/* An AVD exited while being listed. */
		}
	}
	// SDK discovery may vanish while an external headless emulator is still
	// alive. No adb invocation or guest access while enumerating devices.
	const sdk = join(dirname(EMULATOR), "qemu/darwin-aarch64/qemu-system-aarch64");
	const extra = await text(metadata, ["--avds", sdk], 3000);
	for (const row of extra.split("\n")) {
		const [proc, port, key] = row.split(" ");
		const pid = Number(proc);
		if (!key || !validId(`android:${key}`) || !Number.isSafeInteger(pid) || pid <= 1) continue;
		registerAndroid(avds.get(key) ?? add(key), pid, Number(port), join(RUNNING, `pid_${pid}.ini`));
	}
	return [...avds.values()];
}
export type Probe = { identity: string; bytes: number };
export async function measure(units: Unit[]): Promise<Map<string, Probe>> {
	const targets = units.filter((d) => d.on);
	const out = new Map<string, Probe>();
	if (targets.length === 0) return out;
	const result = await text(
		metadata,
		targets.map((d) => (d.android ? String(d.android.pid) : d.key)),
		3500,
	);
	for (const line of result.split("\n")) {
		const [index, pid, start, bytes] = line.split(" ").map(Number);
		const unit = targets[index];
		if (!unit || !pid || !start || !Number.isFinite(bytes) || (unit.android && pid !== unit.android.pid)) continue;
		out.set(unit.id, { identity: `${pid}:${start}`, bytes });
	}
	return out;
}
export async function inventory() {
	const [ios, android] = await Promise.allSettled([iphones(), androids()]);
	const allowed = process.env.RUAH_SIMULATOR_DEVICES?.split(",");
	const units = [
		...(ios.status === "fulfilled" ? ios.value : []),
		...(android.status === "fulfilled" ? android.value : []),
	].filter((u) => !allowed || allowed.includes(u.key) || u.mode === "light");
	const problems: string[] = [];
	if (ios.status === "rejected") problems.push("Xcode");
	if (android.status === "rejected") problems.push("Android");
	const probes = await measure(units).catch(() => {
		problems.push("메모리 측정");
		return new Map<string, Probe>();
	});
	// Stale discovery files (e.g. after a crash) cannot route a capture or input.
	return { units: units.filter((x) => !x.android || probes.has(x.id)), probes, problems };
}

async function lightCopy(template: Unit) {
	const spec = template.ios;
	if (!spec) throw new Notice("iPhone을 선택해 주세요.");
	// Never modify the profile or private data of somebody's existing phone.
	const match = (await iphones()).find(
		(u) => u.mode === "light" && u.ios?.type === spec.type && u.ios.runtime === spec.runtime,
	);
	if (match) return match;
	if (!supportsLightPhone(template.runtime)) throw new Notice("경량 iPhone을 만들려면 iOS 18.5 이상이 필요해요.");
	if (!existsSync(SLIM)) throw new Notice("SimSlim을 찾지 못했어요. 표준으로 시작해 주세요.");
	const name = MARK + spec.type.split(".").pop()!.replaceAll("-", " ");
	const key = await sim(["create", name, spec.type, spec.runtime], 30000);
	if (!UUID.test(key)) throw new Notice("새 iPhone을 만들지 못했어요.");
	try {
		await text(SLIM, ["on", key, "--no-boot", "--except", "web,connectivity,store,photos"], 45000);
		await writeFile(lightPath(key), "1\n", { flag: "wx", mode: 0o600 });
	} catch {
		// Only the empty device made immediately above, never an existing simulator.
		await sim(["delete", key], 15000).catch(() => {});
		throw new Notice("경량 기기를 준비하지 못했어요. 표준 기기는 바꾸지 않았어요.");
	}
	return { ...template, id: `ios:${key}`, key, name, on: false, booting: false, mode: "light" as const };
}

export type Owned = { unit: Unit; identity: string; pid?: number; disarm?: () => void };
async function stamp(unit: Unit) {
	const info = (await measure([unit])).get(unit.id);
	if (!info) throw new Notice("실행한 기기를 확인하지 못했어요.");
	return info.identity;
}
// sys.boot_completed can be 1 while the launcher is unresponsive. Only
// inspect the focus line of a *new* emulator, never an attached one.
export function androidFocus(line: string) {
	if (/Application Not Responding|Application Error|AppNotResponding/i.test(line)) return "blocked";
	return /mCurrentFocus=Window\{[^}]+\}/.test(line) ? "ready" : "waiting";
}
export async function startDevice(
	template: Unit,
	mode: Mode,
	signal: AbortSignal,
	beforeBoot?: (id: string) => void,
): Promise<Owned> {
	signal.throwIfAborted();
	if (!existsSync(metadata)) throw new Notice("기기 확인 도구를 찾을 수 없어요.");
	if (template.ios) {
		const unit = mode === "light" && template.mode !== "light" ? await lightCopy(template) : template;
		if (unit.on || unit.booting) throw new Notice("이미 실행 중이에요. 목록에서 연결해 주세요.");
		signal.throwIfAborted();
		beforeBoot?.(unit.id);
		await sim(["boot", unit.key], 30000);
		const on = { ...unit, on: true };
		let identity = "";
		let disarm: (() => void) | undefined;
		try {
			identity = await stamp(on);
			const [pid, start] = identity.split(":");
			disarm = guard(Number(pid), unit.key, start);
			await sim(["bootstatus", unit.key], 140000, signal);
			await prepareNewPhone(unit.key, async () => (await stamp(on)) === identity, signal);
			return { unit: on, identity, disarm };
		} catch (error) {
			if (identity) await stopDevice({ unit: on, identity, disarm }).catch(() => {});
			if (error instanceof Notice) throw error;
			throw new Notice("iPhone을 준비하지 못했어요. 부팅 상태를 확인해 주세요.");
		}
	}
	const args = [
		"-avd",
		template.key,
		"-no-window",
		"-no-audio",
		"-no-boot-anim",
		"-gpu",
		"host",
		"-no-snapshot",
		...(mode === "light"
			? [
					"-read-only",
					"-lowram",
					"-cores",
					"2",
					"-memory",
					"1280",
					"-vsync-rate",
					"30",
					"-camera-back",
					"none",
					"-camera-front",
					"none",
				]
			: []),
	];
	beforeBoot?.(template.id);
	const proc = spawn(EMULATOR, args, { env: childEnv, stdio: "ignore" });
	let ended = false;
	proc.on("error", () => {
		ended = true;
	});
	proc.on("exit", () => {
		ended = true;
	});
	proc.unref();
	const pid = proc.pid;
	if (!pid) throw new Notice("Android Emulator를 찾을 수 없어요.");
	const disarm = guard(pid, "android");
	proc.once("exit", disarm);
	try {
		const until = Date.now() + 155000;
		let found: Unit | undefined;
		let responsive = 0;
		let booted = false;
		while (!ended && Date.now() < until) {
			signal.throwIfAborted();
			found ??= (await androids()).find((u) => u.key === template.key && u.android?.pid === pid);
			if (found?.android) {
				const serial = found.android.serial;
				booted ||=
					(await text(ADB, ["-s", serial, "shell", "getprop", "sys.boot_completed"], 3000, signal).catch(
						() => "",
					)) === "1";
				if (booted) {
					const focus = androidFocus(
						await text(
							ADB,
							["-s", serial, "shell", "dumpsys window | grep -m 1 'mCurrentFocus='"],
							3500,
							signal,
						).catch(() => ""),
					);
					if (focus === "blocked")
						throw new Notice(
							"Android가 부팅 중에 응답을 멈췄어요. 맥의 부하가 줄면 표준 모드로 다시 시도해 주세요.",
						);
					responsive = focus === "ready" ? responsive + 1 : 0;
				}
				if (responsive >= 2 && !ended) {
					const unit = { ...found, mode };
					return { unit, identity: await stamp(unit), pid, disarm };
				}
			}
			await delay(1000, undefined, { signal });
		}
		throw new Notice(
			ended
				? "에뮬레이터가 시작되지 않았어요. 같은 기기가 실행 중인지 확인해 주세요."
				: "Android 부팅이 너무 오래 걸려요.",
		);
	} catch (err) {
		if (!ended) proc.kill("SIGTERM");
		throw err;
	}
}
// Suspend guest CPU only, without a disk snapshot. No serial guessing, raw
// process suspension, or persistent connection. Keep a resumer only for a VM
// we ourselves asked to pause. A missing API leaves ordinary timed cleanup.
export type Resume = () => Promise<void>;
export async function suspendAndroid(owned: Owned, idle: () => boolean): Promise<Resume | undefined> {
	const { unit, pid, identity } = owned;
	if (!pid || unit.android?.pid !== pid || !idle()) return;
	const channel = async (signal: AbortSignal) => {
		if ((await stamp(unit)) !== identity) throw new Notice("에뮬레이터가 다시 시작됐어요.");
		return connection(unit, signal);
	};
	const request = new AbortController();
	try {
		const client = await channel(request.signal);
		if ((await client.vmState()) !== 1 || !idle()) return;
		try {
			await client.vmPaused(true);
		} catch {
			// A transport error after the command is ambiguous. Still check
			// for our pause before the next access or final shutdown.
		}
	} finally {
		request.abort();
	}
	return async () => {
		const wake = new AbortController();
		try {
			const client = await channel(wake.signal);
			const state = await client.vmState();
			if (state === 1) return;
			if (state !== 3) throw new Error("unexpected VM state");
			await client.vmPaused(false);
			for (let i = 0; i < 10; i++) {
				if ((await client.vmState()) === 1) return;
				await delay(50);
			}
			throw new Error("wake timed out");
		} catch {
			throw new Notice("Android 대기 상태를 해제하지 못했어요. 다시 연결해 주세요.");
		} finally {
			wake.abort();
		}
	};
}
// Closing a view does not confer ownership. Cross-check the original process
// and its start time before acting, even when the UDID or serial is unchanged.
export async function stopDevice(owned: Owned) {
	if (owned.unit.preview) return owned.unit.preview.close();
	await powerDown(owned);
	owned.disarm?.();
}
async function powerDown(owned: Owned) {
	const { unit, identity, pid } = owned;
	const fresh = unit.ios
		? (await iphones()).find((x) => x.id === unit.id)
		: (await androids()).find((x) => x.android?.pid === pid && x.id === unit.id);
	if (!fresh?.on) return;
	if ((await stamp(fresh)) !== identity) return;
	if (fresh.ios) {
		await sim(["shutdown", fresh.key], 25000);
		return;
	}
	if (pid && fresh.android?.pid === pid) {
		process.kill(pid, "SIGTERM");
		const deadline = Date.now() + 18000;
		while (Date.now() < deadline) {
			try {
				process.kill(pid, 0);
			} catch {
				return;
			}
			await delay(300);
		}
		throw new Notice("기기가 아직 종료 중이에요. 잠시 뒤 상태를 확인해 주세요.");
	}
}
