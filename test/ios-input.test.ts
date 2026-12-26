import assert from "node:assert/strict";
import { test } from "node:test";
import { Input, native, swipe } from "../plugins/agent-simulator/core/input.ts";
import { prepareNewPhone, probe, shadowed } from "../plugins/agent-simulator/core/ios-surface.ts";
import { Notice, type Unit } from "../plugins/agent-simulator/core/machine.ts";
import type { Gesture } from "../plugins/agent-simulator/core/wire.ts";

const key = "com.apple.coredevice.dtuhidd.active";
const id = "fixture";
const unit: Unit = {
	id: "ios:fixture",
	key: id,
	name: "test",
	platform: "ios",
	mode: "standard",
	runtime: "iOS",
	on: true,
	booting: false,
	ios: { type: "test", runtime: "test" },
};
const tap = { kind: "tap", x: 0.333, y: 0.4 } as const;
const drag = { kind: "swipe", x: 0.015, y: 0.268, to: { x: 0.997, y: 0.83 }, ms: 380 } as const;

test("only the simulated input surface flag is accepted, never missing or diagnostic output", () => {
	assert.equal(shadowed(` ${key}  1\n`), true);
	assert.equal(shadowed(`${key} 0`), false);
	for (const value of ["", "other 1", `${key} 11`, `${key} 0\n${key} 1`, "unknown local path"]) {
		assert.throws(
			() => shadowed(value),
			(error) => error instanceof Notice && !error.message.includes("path"),
		);
	}
});

function boot(states: boolean[], running: boolean) {
	const calls: string[] = [];
	const abort = new AbortController();
	const ops = {
		async taken(device: string) {
			assert.equal(device, id);
			calls.push("read");
			return states.shift() ?? false;
		},
		async running() {
			calls.push("hub");
			return running;
		},
		async pause() {
			calls.push("wait");
		},
		async heal(device: string) {
			assert.equal(device, id);
			calls.push("heal");
		},
	};
	return {
		calls,
		abort,
		start: (own = async () => true) => prepareNewPhone(id, own, abort.signal, ops),
	};
}

test("a headless boot finishes immediately and only a late attach triggers a single repair", async () => {
	const headless = boot([false], false);
	await headless.start();
	assert.deepEqual(headless.calls, ["read", "hub"]);
	const late = boot([false, false, true, false], true);
	await late.start();
	assert.deepEqual(late.calls, ["read", "hub", "wait", "read", "wait", "read", "heal", "read"]);
	const stillShadowed = boot([true, true], true);
	await assert.rejects(stillShadowed.start(), /Device Hub/);
	assert.deepEqual(stillShadowed.calls, ["read", "heal", "read"]);
	const idleHub = boot([false], true);
	await idleHub.start();
	assert.equal(idleHub.calls.filter((c) => c === "wait").length, 20);
	assert.ok(!idleHub.calls.includes("heal"));
});

test("no restart after cancellation or on a replacement boot, including a race during the identity check", async () => {
	const stale = boot([true], true);
	await assert.rejects(
		stale.start(async () => false),
		Notice,
	);
	assert.ok(!stale.calls.includes("heal"));
	const stopped = boot([true], false);
	await assert.rejects(
		stopped.start(async () => {
			stopped.abort.abort();
			return true;
		}),
	);
	assert.ok(!stopped.calls.includes("heal"));
	const changed = boot([true], true);
	let same = true;
	await assert.rejects(
		changed.start(async () => {
			const before = same;
			same = false;
			return before;
		}),
		Notice,
	);
	assert.deepEqual(changed.calls, ["read", "heal"]);
});

test("rotated swipes keep fractional endpoints without inflating the helper's distance-based step count", () => {
	for (const rotation of [0, 1, 2, 3]) {
		for (const ms of [50, 380, 2000]) {
			const m = swipe({ ...drag, ms }, rotation);
			assert.deepEqual({ x: m.startX / m.width, y: m.startY / m.height }, native(drag, rotation));
			assert.deepEqual({ x: m.endX / m.width, y: m.endY / m.height }, native(drag.to, rotation));
			assert.equal(m.duration, ms / 1000);
			// Baguette 0.6.1: FingerPace moves at most 10 points every 8ms.
			const travel = Math.hypot(m.endX - m.startX, m.endY - m.startY);
			assert.ok(Math.ceil(travel / 10) <= Math.ceil(m.duration * 120));
		}
	}
});

function lane() {
	let blocked = false;
	const sent: Gesture[] = [];
	const disconnect: (() => void)[] = [];
	let checks = 0;
	const ios = {
		open(_unit: Unit, signal: AbortSignal, ended: () => void) {
			disconnect.push(ended);
			return async (gesture: Gesture) => {
				signal.throwIfAborted();
				sent.push(gesture);
			};
		},
		async check(_id: string, _signal: AbortSignal, _recentlyClear = false) {
			checks++;
			if (blocked) throw new Notice("Device Hub");
		},
	};
	const input = new Input(unit, 0, () => {}, ios);
	return {
		input,
		ios,
		sent,
		disconnect,
		checks: () => checks,
		block: (b: boolean) => {
			blocked = b;
		},
	};
}

test("an attached hub blocks the next event on a warm input lane; nothing is retried", async () => {
	const l = lane();
	l.input.prepare();
	await l.input.send(tap);
	l.block(true);
	await assert.rejects(l.input.send(tap), /Device Hub/);
	assert.deepEqual(l.sent, [tap]);
	l.block(false);
	await l.input.send(tap);
	assert.deepEqual(l.sent, [tap, tap]);
	l.input.close();
});

test("one check per finger, no state probes for moves and a held finger can still lift", async () => {
	const l = lane();
	const finger = { kind: "touch", x: 0.2, y: 0.4 } as const;
	await l.input.send({ ...finger, phase: "down" });
	l.block(true);
	await l.input.send({ ...finger, phase: "move", y: 0.5 });
	await l.input.send({ ...finger, phase: "up", y: 0.5 });
	assert.equal(l.checks(), 1);
	assert.equal(l.sent.length, 3);
	await assert.rejects(l.input.send({ ...finger, phase: "down" }), Notice);
	await l.input.send({ ...finger, phase: "up" });
	assert.equal(l.sent.length, 3);
	l.input.close();
});

test("input queued before takeover is not sent after the asynchronous preflight", async () => {
	const l = lane();
	const pending = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	l.ios.check = async () => {
		started.resolve();
		await pending.promise;
	};
	const done = assert.rejects(l.input.send(tap));
	const queued = assert.rejects(l.input.send(tap));
	await started.promise;
	l.input.close();
	pending.resolve();
	await Promise.all([done, queued]);
	assert.deepEqual(l.sent, []);
});

test("idle helpers reconnect; a late conflict is reported without repeating a swipe", async () => {
	const l = lane();
	l.input.prepare();
	l.disconnect[0]!();
	await l.input.send(tap);
	assert.equal(l.disconnect.length, 2);
	l.ios.check = async () => {
		if (l.sent.includes(drag)) throw new Notice("lost");
	};
	await assert.rejects(l.input.send(drag), /화면을 확인/);
	assert.deepEqual(l.sent, [tap, drag]);
	l.input.close();
});

test("the only retry is one read for a cold guest; never forward process data or retry after cancellation", async () => {
	const abort = new AbortController();
	let attempts = 0;
	const flaky = async (args: string[]) => {
		assert.deepEqual(args, ["spawn", id, "notifyutil", "-g", key]);
		if (++attempts === 1) throw new Error("cold");
		return `${key} 0`;
	};
	assert.equal(await probe(id, abort.signal, flaky), false);
	assert.equal(attempts, 2);
	attempts = 0;
	await assert.rejects(
		probe(id, abort.signal, async () => {
			attempts++;
			throw new Error("internal command data");
		}),
		(e) => e instanceof Notice && !e.message.includes("internal"),
	);
	assert.equal(attempts, 2);
	attempts = 0;
	await assert.rejects(
		probe(id, abort.signal, async () => {
			attempts++;
			abort.abort();
			throw new Error("late");
		}),
	);
	assert.equal(attempts, 1);
});

test("typing can reuse a fresh check but a discrete tap or swipe always checks the guest", async () => {
	const l = lane();
	const hints: boolean[] = [];
	l.ios.check = async (_id, _signal, recent = false) => {
		hints.push(recent);
	};
	await l.input.send({ kind: "text", text: "a" });
	await l.input.send({ kind: "key", code: "KeyB", shift: false });
	await l.input.send({ kind: "text", text: "long paste" });
	await l.input.send(tap);
	await l.input.send(drag);
	assert.deepEqual(hints, [false, true, false, false, false, true]);
	l.input.close();
});
