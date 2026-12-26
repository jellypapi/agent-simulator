// Xcode 27's Device Hub can take the simulated digitizer. Baguette's JSON
// acknowledgement is then still "ok" (tddworks/baguette#77). Ask the guest,
// not the host process list, whether a particular phone has been taken.
import { setTimeout as delay } from "node:timers/promises";
import { BAG, Notice, sim, text, user } from "./machine.ts";

const key = "com.apple.coredevice.dtuhidd.active";
const unreadable = () => new Notice("iPhone의 입력 상태를 확인하지 못했어요. 기기가 켜져 있는지 확인해 주세요.");

export function shadowed(line: string): boolean {
	const [name, state, extra] = line.trim().split(/\s+/);
	if (name !== key || extra !== undefined || (state !== "0" && state !== "1")) throw unreadable();
	return state === "1";
}

// A freshly booted phone can stall one simctl spawn while system apps
// finish loading. Retry the read once, never a gesture, and fail closed.
export async function probe(udid: string, signal: AbortSignal, read = sim) {
	const args = ["spawn", udid, "notifyutil", "-g", key];
	const once = async (timeout: number) => {
		signal.throwIfAborted();
		return read(args, timeout, signal);
	};
	const value = await once(3000)
		.catch(() => once(5000))
		.catch(() => {
			signal.throwIfAborted();
			throw unreadable();
		});
	signal.throwIfAborted();
	return shadowed(value);
}

// Never heal an existing session on connect, capture, or input: healing
// restarts SpringBoard and would kill the very app being tested.
export async function checkInput(udid: string, signal: AbortSignal, recentlyClear = false) {
	// A clear guest cannot newly attach without the host app. Avoid a
	// second simctl launch after a swipe or for each key in a typing burst.
	if (recentlyClear && !(await system.running())) return;
	if (await probe(udid, signal)) {
		throw new Notice(
			"Device Hub가 이 iPhone의 입력을 먼저 잡았어요. 작업을 저장하고 이 기기만 끈 뒤 시뮬레이터에서 다시 켜 주세요.",
		);
	}
}

const system = {
	taken: probe,
	async running() {
		// An inexpensive hint only. A running app alone never triggers repair.
		return text("/usr/bin/pgrep", ["-x", "-u", String(user), "DeviceHub"], 1200).then(
			() => true,
			() => false,
		);
	},
	pause: (signal: AbortSignal): Promise<void> => delay(500, undefined, { signal }),
	async heal(udid: string, signal: AbortSignal) {
		await text(BAG, ["heal", "--udid", udid], 45000, signal);
	},
};

// Called exclusively after our own successful simctl boot, while holding
// both locks and before publishing the device or allowing any app launch.
export async function prepareNewPhone(
	udid: string,
	sameBoot: () => Promise<boolean>,
	signal: AbortSignal,
	ops = system,
) {
	signal.throwIfAborted();
	let conflict = await ops.taken(udid, signal);
	if (!conflict && (await ops.running())) {
		// dtuhidd registers shortly AFTER bootstatus reports completion.
		const deadline = performance.now() + 10000;
		for (let i = 0; i < 20 && !conflict && performance.now() < deadline; i++) {
			await ops.pause(signal);
			conflict = await ops.taken(udid, signal);
		}
	}
	const check = async () => {
		signal.throwIfAborted();
		if (!(await sameBoot())) throw new Notice("준비 중에 iPhone이 다시 켜졌어요. 다시 연결해 주세요.");
		signal.throwIfAborted();
	};
	await check();
	if (!conflict) return;
	await ops.heal(udid, signal);
	await check();
	if (await ops.taken(udid, signal)) throw new Notice("Device Hub와 입력이 충돌해 iPhone을 준비하지 못했어요.");
}
