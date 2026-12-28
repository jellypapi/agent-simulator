import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { Window } from "../peer.ts";
import type { Preview } from "../plugins/agent-simulator/core/apk.ts";
import type { Frame, Unit } from "../plugins/agent-simulator/core/machine.ts";
import { type Peer, Rack, type System } from "../plugins/agent-simulator/core/rack.ts";
import type { ServerMessage } from "../plugins/agent-simulator/core/wire.ts";

const id = "android:qa";
const tap = { kind: "tap" as const, x: 0.5, y: 0.75 };
function demo(on = true) {
	const unit: Unit = {
		id,
		name: "qa",
		platform: "android",
		runtime: "API 36",
		key: "qa",
		mode: "standard",
		on,
		booting: false,
	};
	const events: string[] = [];
	let stamp = "1:300",
		pressure = 1;
	let send: (f: Frame) => void = () => {};
	const system: System = {
		idle: 40,
		overloaded: () => false,
		pressure: async () => pressure,
		inventory: async () => ({
			units: [{ ...unit }],
			probes: new Map([[id, { identity: stamp, bytes: 1234 }]]),
			problems: [],
		}),
		startDevice: async (d, mode) => {
			events.push("boot");
			unit.on = true;
			unit.mode = mode;
			return { identity: stamp, unit: { ...d, on: true, mode } };
		},
		stopDevice: async () => {
			events.push("shutdown");
			unit.on = false;
		},
		orientation: async () => 0,
		screenshot: async () => Buffer.from("image"),
		stream: (_d, paint) => {
			send = paint;
			return {
				slow: false,
				start: () => events.push("feed"),
				close: () => events.push("release-feed"),
				setRotation: () => {},
				tune: () => {},
			};
		},
		input: () => ({
			send: async () => {
				events.push("touch");
			},
			close: () => {
				events.push("release-input");
			},
		}),
	};
	const rack = new Rack(system);
	function person(session = "a") {
		const messages: ServerMessage[] = [],
			frames: Frame[] = [];
		const p: Peer = { session, alive: () => true, tell: (m) => messages.push(m), draw: (f) => frames.push(f) };
		return Object.assign(p, { messages, frames });
	}
	return {
		rack,
		unit,
		system,
		events,
		person,
		frame: (v: number) => send({ bytes: Buffer.from([v]), rotation: 0 }),
		replace: () => {
			stamp = "2:400";
		},
		low: () => {
			pressure = 2;
		},
	};
}
test("two viewers share one stream and release only their own handles", async () => {
	const { rack, person, events, frame } = demo();
	const a = person(),
		b = person("b");
	await rack.refresh();
	rack.watch(a, id);
	rack.watch(b, id);
	assert.equal(rack.devices("a")[0].viewers, 2);
	frame(1);
	assert.equal(a.frames[0], b.frames[0]);
	rack.leave(a);
	frame(2);
	assert.equal(a.frames.length, 1);
	assert.equal(b.frames.length, 2);
	assert.deepEqual(events, ["feed"]);
	rack.leave(b);
	assert.deepEqual(events, ["feed", "release-feed"]);
	await rack.close();
	assert.ok(!events.includes("shutdown"));
});
test("a human can take over, another window or session cannot steal input", async () => {
	const { rack, person, events } = demo();
	const a = person(),
		b = person("b");
	await rack.connect("a", id);
	await assert.rejects(rack.connect("b", id));
	rack.watch(a, id);
	rack.watch(b, id);
	await rack.agentInput("a", id, tap);
	assert.throws(() => rack.act(a, tap));
	rack.control(a, true);
	assert.throws(() => rack.control(b, true));
	assert.throws(() => rack.agentInput("a", id, tap));
	assert.throws(() => rack.agentCapture("a", id));
	await rack.act(a, tap);
	rack.control(a, false);
	await rack.agentInput("a", id, tap);
	rack.release("a", id);
	await rack.connect("b", id);
	assert.equal(events.filter((x) => x === "touch").length, 3);
	await rack.close();
});
test("one boot per platform: viewer exit does not kill a device during testing", async () => {
	const { rack, person, events } = demo(false);
	const p = person();
	const both = await Promise.allSettled([rack.start(id, "standard"), rack.start(id, "standard")]);
	assert.equal(both.filter((s) => s.status === "fulfilled").length, 1);
	assert.deepEqual(events, ["boot"]);
	rack.watch(p, id);
	await wait(65);
	assert.ok(!events.includes("shutdown"));
	await rack.connect("a", id);
	await assert.rejects(rack.stop(id, p));
	rack.leave(p);
	rack.release("a", id);
	await wait(70);
	assert.equal(events.filter((v) => v === "shutdown").length, 1);
	await rack.close();
});
test("external process replacement breaks the old ownership even for the same id", async () => {
	const { rack, person, events, replace } = demo(false);
	await rack.start(id, "light");
	const p = person();
	rack.watch(p, id);
	replace();
	await rack.refresh(true);
	await assert.rejects(rack.stop(id, p));
	assert.equal(rack.devices("a")[0].owned, false);
	await rack.close();
	assert.ok(!events.includes("shutdown"));
});
test("stop requires exclusive view and plugin-owned power", async () => {
	const { rack, person, events } = demo(false);
	const a = person(),
		b = person();
	await rack.start(id, "light");
	rack.watch(a, id);
	rack.watch(b, id);
	await assert.rejects(rack.stop(id, a));
	rack.leave(b);
	await rack.stop(id, a);
	await rack.close();
	assert.equal(events.filter((e) => e === "shutdown").length, 1);
});
test("load and memory pressure block only new boots, never already running devices", async () => {
	const { rack, system, low, events, unit } = demo(false);
	system.overloaded = () => true;
	await assert.rejects(rack.start(id, "light"), /기다리는 작업/);
	system.overloaded = () => false;
	low();
	await assert.rejects(rack.start(id, "light"), /메모리/);
	unit.on = true;
	system.overloaded = () => true;
	assert.equal(await rack.start(id, "standard"), id);
	assert.deepEqual(events, []);
	await rack.close();
});
test("backpressure: each slow socket retains only one latest frame; close releases the source", async () => {
	const { rack, events, frame } = demo();
	const delivered: Buffer[] = [];
	const eventsIn = new EventEmitter();
	const socket = Object.assign(eventsIn, {
		readyState: 1,
		OPEN: 1,
		bufferedAmount: 0,
		send(data: unknown) {
			if (Buffer.isBuffer(data)) delivered.push(data);
		},
		close() {
			eventsIn.emit("close");
		},
		terminate() {
			eventsIn.emit("close");
		},
	});
	await rack.refresh();
	const peer = new Window("one", socket as unknown as WebSocketHandle, rack);
	peer.open();
	const say = (v: unknown) => socket.emit("message", Buffer.from(JSON.stringify(v)), false);
	say({ kind: "watch", id });
	for (let i = 1; i <= 100; i++) frame(i);
	assert.equal(delivered.length, 1);
	say({ kind: "ack", seq: 99 });
	assert.equal(delivered.length, 1);
	say({ kind: "ack", seq: 1 });
	assert.equal(delivered.at(-1)?.at(-1), 100);
	socket.emit("close");
	assert.deepEqual(events, ["feed", "release-feed"]);
	await rack.close();
});

test("a rejected stop retains the original owner and cannot shut down a future boot", async () => {
	const { rack, system, person, events, replace } = demo(false);
	const p = person();
	await rack.start(id, "light");
	rack.watch(p, id);
	system.stopDevice = async () => {
		throw Error("transient");
	};
	await assert.rejects(rack.stop(id, p), /transient/);
	assert.equal(rack.devices("a")[0].owned, true);
	assert.equal(rack.devices("a")[0].viewers, 0);
	replace();
	await rack.refresh(true);
	assert.equal(rack.devices("a")[0].owned, false);
	assert.deepEqual(events, ["boot", "feed", "release-feed"]);
	await rack.close();
});

test("changing device or closing the pane cancels a capture before it can enter another chat", async () => {
	const { rack, system, person } = demo();
	let finish: (pixels: Buffer) => void = () => {};
	system.screenshot = () =>
		new Promise((resolve) => {
			finish = resolve;
		});
	const p = person();
	await rack.refresh();
	rack.watch(p, id);
	const file = rack.capture(p, new AbortController().signal);
	rack.leave(p);
	finish(Buffer.from("private"));
	await assert.rejects(file, /연결/);
	await rack.close();
});

test("a pending agent capture cannot cross a human takeover, even after handing back", async () => {
	const { rack, system, person } = demo();
	const viewer = person();
	let finish: (b: Buffer) => void = () => {};
	let aborted = false;
	system.screenshot = (_d, signal) =>
		new Promise((resolve) => {
			signal?.addEventListener("abort", () => {
				aborted = true;
			});
			finish = resolve;
		});
	await rack.connect("a", id);
	rack.watch(viewer, id);
	const shot = rack.agentCapture("a", id);
	assert.throws(() => rack.agentCapture("a", id), /캡처 중/);
	rack.control(viewer, true);
	assert.equal(aborted, true);
	rack.control(viewer, false);
	finish(Buffer.from("private"));
	await assert.rejects(shot, /취소/);
	await rack.close();
});

test("a stale poll cannot undo a completed boot or drop its idle cleanup", async () => {
	const { rack, system, events } = demo(false);
	const start = system.startDevice;
	let boot: () => void = () => {};
	const paused = new Promise<void>((resolve) => {
		boot = resolve;
	});
	let announce: () => void = () => {};
	const entered = new Promise<void>((resolve) => {
		announce = resolve;
	});
	system.startDevice = async (...args) => {
		announce();
		await paused;
		return start(...args);
	};
	const launching = rack.start(id, "standard");
	await entered;
	const original = system.inventory;
	let next: () => void = () => {};
	const hold = new Promise<void>((resolve) => {
		next = resolve;
	});
	system.inventory = async () => {
		const state = await original();
		await hold;
		return state;
	};
	const slow = rack.refresh(true);
	boot();
	await launching;
	next();
	await slow;
	assert.equal(rack.devices("a")[0].owned, true);
	assert.equal(rack.devices("a")[0].state, "on");
	await rack.close();
	assert.deepEqual(events, ["boot", "shutdown"]);
});

test("a plugin load or a list alone starts no simulator or capture", async () => {
	const { rack, events, person } = demo(false);
	const p = person();
	rack.add(p);
	await rack.refresh();
	rack.list(p);
	rack.remove(p);
	await rack.close();
	assert.deepEqual(events, []);
});

test("an abandoned agent lease returns to view-only without shutting down an external device", async () => {
	const { rack, events, person } = demo();
	const p = person();
	await rack.connect("a", id);
	rack.watch(p, id);
	assert.equal(rack.devices("a")[0].agent, "mine");
	await wait(75);
	assert.equal(rack.devices("a")[0].agent, "none");
	assert.throws(() => rack.agentCapture("a", id));
	await assert.rejects(rack.stop(id, p), /플러그인/);
	await rack.close();
	assert.deepEqual(events, ["feed", "release-feed"]);
});

function pretendApk(session = "a") {
	let end: (() => void) | undefined;
	const app = {
		session,
		id: "apk:38112233-4567-4396-ab89-112299110000",
		webView: false,
		closed: false,
		memory: 2468,
		launch: async (onExit: () => void): Promise<Unit> => {
			end = onExit;
			return {
				id: app.id,
				name: "private.apk",
				platform: "android",
				runtime: "APK 미리보기",
				key: app.id,
				mode: "preview",
				on: true,
				booting: false,
				preview: app as unknown as Preview,
			};
		},
		measure: async () => {},
		close: async () => {
			app.closed = true;
			end?.();
		},
	};
	return app as unknown as Preview;
}
test("a preview is visible and controllable only in its session, survives scans and never takes the Android boot slot", async () => {
	const { rack, person, events, system } = demo(false);
	const app = pretendApk();
	const a = person(),
		b = person("b");
	const key = app.id;
	const off = system.stopDevice;
	system.stopDevice = async (owned) => (owned.unit.preview ? owned.unit.preview.close() : off(owned));
	try {
		await rack.refresh();
		await rack.preview(app);
		await rack.refresh(true);
		const listed = rack.devices("a").find((d) => d.id === key);
		assert.equal(listed?.mode, "preview");
		assert.equal(listed?.memory, 2468);
		assert.equal(
			rack.devices("b").some((d) => d.id === key),
			false,
		);
		assert.throws(() => rack.watch(b, key));
		await assert.rejects(rack.stop(key, b));
		await assert.rejects(rack.connect("b", key));
		await assert.rejects(rack.start(key, "standard"));
		assert.equal((await rack.connect("a", key)).android, undefined);
		rack.watch(a, key);
		rack.control(a, true);
		assert.throws(() => rack.agentCapture("a", key));
		assert.throws(() => rack.agentInput("a", key, tap));
		await rack.act(a, tap);
		rack.control(a, false);
		await rack.agentInput("a", key, tap);
		rack.release("a", key);
		assert.equal(await rack.start(id, "light"), id);
		assert.equal(app.closed, false);
		await rack.stop(key, a);
		assert.ok(app.closed);
		assert.ok(!rack.devices("a").some((d) => d.id === key));
		assert.ok(events.includes("boot"));
		assert.ok(!events.includes("shutdown"));
	} finally {
		await rack.close();
	}
});
test("preview exit retires the feed and idle shutdown touches only the app", async () => {
	const { rack, person, system } = demo();
	const a = person();
	let stopped = 0;
	system.stopDevice = async ({ unit }) => {
		stopped++;
		assert.ok(unit.preview);
		await unit.preview.close();
	};
	try {
		const app = pretendApk();
		await rack.refresh();
		await rack.preview(app);
		rack.watch(a, app.id);
		await app.close();
		assert.equal(stopped, 0);
		assert.ok(a.messages.some((m) => m.kind === "error" && m.fatal));
		assert.equal(rack.devices("a").length, 1);
		const next = pretendApk();
		await rack.preview(next);
		rack.watch(a, next.id);
		await wait(66);
		assert.equal(next.closed, false);
		rack.leave(a);
		await wait(70);
		assert.equal(stopped, 1);
		assert.equal(next.closed, true);
		assert.equal(rack.devices("a")[0].state, "on");
	} finally {
		await rack.close();
	}
});
function uploadPeer() {
	const { rack } = demo();
	const sent: ServerMessage[] = [];
	const stream = new EventEmitter();
	let code = 0;
	const socket = Object.assign(stream, {
		readyState: 1,
		OPEN: 1,
		bufferedAmount: 0,
		send(raw: string) {
			sent.push(JSON.parse(raw));
		},
		close(value: number) {
			code = value;
			stream.emit("close");
		},
		terminate() {
			this.close(1006);
		},
	});
	const page = new Window("a", socket as unknown as WebSocketHandle, rack);
	const msg = (v: unknown) => stream.emit("message", Buffer.from(JSON.stringify(v)), false);
	const chunk = () => stream.emit("message", Buffer.alloc(32), true);
	let pass: () => void = () => {},
		signal: AbortSignal | undefined;
	const gate = new Promise<void>((ok) => {
		pass = ok;
	});
	const app = Object.assign(pretendApk(), {
		chunk: async () => {
			await gate;
			return 32;
		},
		writer: { complete: false },
		ended: new Promise<void>(() => {}),
	});
	rack.prepare = async (_session, _source, cancel) => {
		signal = cancel;
		return app;
	};
	page.open();
	msg({ kind: "apk", ownBuild: true, name: "own.apk", size: 1024 });
	return { rack, page, sent, msg, chunk, pass, code: () => code, aborted: () => signal?.aborted };
}
test("page sends ACK only after disk write; switching away cancels the upload", async () => {
	const u = uploadPeer();
	try {
		await wait(0);
		assert.deepEqual(u.sent, [{ kind: "upload", offset: 0 }]);
		u.chunk();
		await wait(0);
		assert.equal(u.sent.length, 1);
		u.pass();
		await wait(0);
		assert.deepEqual(u.sent.at(-1), { kind: "upload", offset: 32 });
		u.msg({ kind: "leave" });
		assert.equal(u.aborted(), true);
		u.chunk();
		assert.equal(u.code(), 1008);
	} finally {
		u.page.close();
		await u.rack.close();
	}
});
test("a second concurrent binary chunk or disconnect cancels pending work", async () => {
	for (const overflow of [true, false]) {
		const u = uploadPeer();
		try {
			await wait(0);
			u.chunk();
			if (overflow) {
				u.chunk();
				assert.equal(u.code(), 1008);
			} else u.page.close();
			assert.equal(u.aborted(), true);
			u.pass();
			await wait(0);
			assert.equal(u.sent.length, 1);
		} finally {
			u.page.close();
			await u.rack.close();
		}
	}
});

test("end of one run cannot release, drive or capture another conversation's device in the same session", async () => {
	const { rack, events } = demo(false);
	try {
		await rack.connect("team", id, "light", "sub");
		await assert.rejects(rack.connect("team", id, undefined, "main"));
		assert.equal(rack.devices("team", "main")[0].agent, "other");
		assert.throws(() => rack.agentInput("team", id, tap, "main"));
		assert.throws(() => rack.agentCapture("team", id, "main"));
		rack.release("team", id, "main");
		rack.finishRun("team", "main");
		assert.equal(rack.devices("team", "sub")[0].agent, "mine");
		await rack.agentInput("team", id, tap, "sub");
		rack.finishRun("team", "sub");
		assert.equal(rack.devices("team")[0].agent, "none");
		assert.ok(events.includes("release-input"));
		assert.ok(rack.devices("team")[0].idleUntil);
		await rack.connect("team", id, "light", "next");
		rack.finishRun("team", "sub");
		assert.equal(rack.devices("team", "next")[0].agent, "mine");
		assert.equal(rack.devices("team")[0].idleUntil, undefined);
		assert.equal(events.filter((x) => x === "boot").length, 1);
	} finally {
		await rack.close();
	}
});
test("run end during boot cancels admission and cleans the newly booted device", async () => {
	const { rack, system, events } = demo(false);
	const start = system.startDevice,
		entered = Promise.withResolvers<void>(),
		gate = Promise.withResolvers<void>();
	system.startDevice = async (...args) => {
		entered.resolve();
		await gate.promise;
		return start(...args);
	};
	const boot = rack.connect("a", id, "light", "cancelled");
	await entered.promise;
	rack.finishRun("a", "cancelled");
	gate.resolve();
	await assert.rejects(boot);
	assert.deepEqual(events, ["boot", "shutdown"]);
	assert.equal(rack.devices("a")[0].owned, false);
	await rack.close();
});
test("worker loss costs one lease timeout, not a lease plus a warm period", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, system, events } = demo(false);
	system.idle = 180000;
	await rack.connect("a", id, "standard", "lost");
	t.mock.timers.tick(179999);
	assert.equal(events.includes("shutdown"), false);
	t.mock.timers.tick(1);
	await wait(0);
	assert.deepEqual(events, ["boot", "shutdown"]);
	await rack.close();
});
test("pressure evicts idle owners early but a stale pressure probe cannot touch a reconnected controller", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, system, events } = demo(false);
	system.idle = 180000;
	await rack.connect("a", id, "light", "old");
	rack.finishRun("a", "old");
	const probe = Promise.withResolvers<number>();
	system.pressure = () => probe.promise;
	t.mock.timers.tick(1500);
	await rack.connect("a", id, undefined, "new");
	probe.resolve(2);
	await wait(0);
	assert.ok(!events.includes("shutdown"));
	assert.equal(rack.devices("a")[0].agent, "mine");
	rack.finishRun("a", "new");
	t.mock.timers.tick(20000);
	await wait(0);
	assert.deepEqual(events, ["boot", "shutdown"]);
	await rack.close();
});
test("human takeover survives run end, pressure and the warm deadline", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, system, events, person, low } = demo(false);
	system.idle = 180000;
	const peer = person();
	await rack.connect("a", id, "light", "r");
	rack.watch(peer, id);
	rack.control(peer, true);
	await rack.act(peer, tap);
	rack.finishRun("a", "r");
	low();
	t.mock.timers.tick(400000);
	await wait(0);
	assert.equal(rack.devices("a")[0].idleUntil, undefined);
	assert.ok(!events.includes("shutdown"));
	await rack.act(peer, tap);
	rack.leave(peer);
	t.mock.timers.tick(1500);
	await wait(0);
	assert.equal(events.filter((v) => v === "shutdown").length, 1);
	await rack.close();
});
test("only our agent-launched Android sleeps; concurrent reconnects share one wake and feed", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { unit, rack, system, events, person } = demo(false);
	system.idle = 180000;
	unit.android = { pid: 123, serial: "emulator-5010", file: "mock" };
	const gate = Promise.withResolvers<void>();
	system.suspendAndroid = async (_owned, idle) => {
		assert.ok(idle());
		events.push("suspend");
		await gate.promise;
		return async () => {
			events.push("wake");
		};
	};
	await rack.connect("a", id, "light", "run");
	rack.finishRun("a", "run");
	assert.equal(rack.devices("a")[0].idleUntil, 121000);
	t.mock.timers.tick(3000);
	assert.ok(events.includes("suspend"));
	const a = person(),
		b = person("b");
	const awake = [rack.watch(a, id), rack.watch(b, id)];
	assert.ok(!events.includes("feed"));
	gate.resolve();
	await Promise.all(awake);
	assert.deepEqual(events, ["boot", "suspend", "wake", "feed"]);
	rack.leave(a);
	t.mock.timers.tick(122000);
	await wait(0);
	assert.equal(events.length, 4);
	rack.leave(b);
	t.mock.timers.tick(120000);
	await wait(0);
	assert.deepEqual(events.slice(-4), ["release-feed", "suspend", "wake", "shutdown"]);
	await rack.close();
});
test("an external or manually started Android never receives a VM pause command", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	for (const external of [true, false]) {
		const { rack, unit, system, events } = demo(external);
		system.idle = 180000;
		unit.android = { pid: 123, serial: "emulator-5010", file: "mock" };
		system.suspendAndroid = async () => {
			events.push("unexpected pause");
			return undefined;
		};
		if (!external) await rack.start(id, "light");
		await rack.connect("a", id, undefined, "r");
		rack.finishRun("a", "r");
		t.mock.timers.tick(120000);
		await wait(0);
		assert.deepEqual(events, external ? [] : ["boot", "shutdown"]);
		await rack.close();
	}
});
test("iPhone and APK use independent warm windows and stale expiry cannot stop a new lease", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, system, unit, events } = demo(false);
	system.idle = 180000;
	unit.platform = "ios";
	const apk = pretendApk();
	const stop = system.stopDevice;
	system.stopDevice = async (owned) => (owned.unit.preview ? owned.unit.preview.close() : stop(owned));
	await rack.connect("a", id, "standard", "main");
	await rack.preview(apk);
	await rack.connect("a", apk.id, undefined, "child");
	rack.finishRun("a", "child");
	assert.equal(rack.devices("a")[0].agent, "mine");
	rack.finishRun("a", "main");
	assert.deepEqual(
		rack.devices("a").map((d) => d.idleUntil),
		[181000, 31000],
	);
	t.mock.timers.tick(29999);
	assert.ok(!apk.closed);
	t.mock.timers.tick(1);
	await wait(0);
	assert.ok(apk.closed);
	await rack.connect("a", id, undefined, "resume");
	t.mock.timers.tick(150_000);
	await wait(0);
	assert.ok(!events.includes("shutdown"));
	rack.finishRun("a", "resume");
	t.mock.timers.tick(180_000);
	await wait(0);
	assert.ok(events.includes("shutdown"));
	await rack.close();
});

test("parked automatic panes skip recurring SDK inventory until someone resumes", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
	const { rack, system, person } = demo();
	let count = 0;
	const scan = system.inventory;
	system.inventory = async () => {
		count++;
		return scan();
	};
	const parked = Object.assign(person(), { quiet: true });
	rack.add(parked);
	t.mock.timers.tick(36000);
	await wait(0);
	assert.equal(count, 0);
	const user = person("b");
	rack.add(user);
	t.mock.timers.tick(12000);
	await wait(0);
	assert.equal(count, 1);
	rack.remove(user);
	t.mock.timers.tick(12000);
	await wait(0);
	assert.equal(count, 1);
	parked.quiet = false;
	t.mock.timers.tick(12000);
	await wait(0);
	assert.equal(count, 2);
	rack.remove(parked);
	await rack.close();
});
test("a failed wake never opens a feed or consumes the lease, and cannot block cleanup", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { system, unit, rack, events, person } = demo(false);
	system.idle = 180000;
	unit.android = { pid: 123, serial: "emulator-5010", file: "mock" };
	system.suspendAndroid = async () => async () => {
		throw new Error("paused device unavailable");
	};
	await rack.connect("test", id, "light", "first");
	rack.finishRun("test", "first");
	t.mock.timers.tick(3000);
	await wait(0);
	await assert.rejects(rack.connect("test", id, undefined, "next"), /unavailable/);
	const watcher = person();
	await assert.rejects(async () => rack.watch(watcher, id), /unavailable/);
	const row = rack.devices("test")[0];
	assert.equal(row.agent, "none");
	assert.equal(row.viewers, 0);
	assert.ok(row.owned && row.idleUntil);
	await rack.close();
	assert.deepEqual(events, ["boot", "shutdown"]);
});
test("an old run's delayed capture never crosses a release and reconnect", async () => {
	const { rack, system } = demo();
	const gate = Promise.withResolvers<Buffer>();
	system.screenshot = async () => gate.promise;
	await rack.connect("team", id, undefined, "old");
	const pending = rack.agentCapture("team", id, "old");
	rack.finishRun("team", "old");
	await rack.connect("team", id, undefined, "new");
	gate.resolve(Buffer.from("private"));
	await assert.rejects(pending, /취소/);
	assert.equal(rack.devices("team", "new")[0].agent, "mine");
	await rack.close();
});

function phonePair() {
	const fixture = demo(false);
	const { unit, system, events } = fixture;
	const ios = { type: "iPhone", runtime: "iOS-27-2" };
	const original: Unit = { ...unit, id: "ios:stock", key: "stock", platform: "ios", ios };
	const copy: Unit = { ...original, id: "ios:ui", key: "ui", mode: "light" };
	system.idle = 180_000;
	system.inventory = async () => ({
		units: [original, copy].map((v) => ({ ...v })),
		probes: new Map([original, copy].filter((v) => v.on).map((v) => [v.id, { identity: v.key, bytes: 1 }])),
		problems: [],
	});
	system.startDevice = async (_, mode, _signal, hold) => {
		const target = mode === "light" ? copy : original;
		hold?.(target.id);
		events.push(`boot ${mode}`);
		target.on = true;
		return { identity: target.key, unit: { ...target } };
	};
	system.stopDevice = async ({ unit }) => {
		events.push(`stop ${unit.mode}`);
		(unit.id === copy.id ? copy : original).on = false;
	};
	return { ...fixture, original, copy };
}

test("a standard iPhone can be reused across a two-minute build without retaining control", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, original, events } = phonePair();
	t.after(() => rack.close());
	await rack.connect("a", original.id, "standard", "one");
	rack.release("a", original.id, "one");
	assert.equal(rack.devices("a")[0].agent, "none");
	t.mock.timers.tick(120_000);
	await wait(0);
	assert.deepEqual(events, ["boot standard"]);
	const resumed = await rack.connect("a", original.id, undefined, "two");
	assert.equal(resumed.id, original.id);
	assert.equal(resumed.mode, "standard");
	rack.finishRun("a", "one");
	t.mock.timers.tick(60_000);
	await wait(0);
	assert.equal(rack.devices("a", "two")[0].agent, "mine");
	rack.finishRun("a", "two");
	t.mock.timers.tick(179_999);
	await wait(0);
	assert.deepEqual(events, ["boot standard"]);
	t.mock.timers.tick(1);
	await wait(0);
	assert.deepEqual(events, ["boot standard", "stop standard"]);
});

test("a quick iPhone check can resume beyond 90s by either id without another boot", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, original, copy, events } = phonePair();
	t.after(() => rack.close());
	const first = await rack.connect("a", original.id, "light", "one");
	assert.equal(first.id, copy.id);
	rack.finishRun("a", "one");
	assert.equal(rack.devices("a").find((v) => v.id === copy.id)?.idleUntil, 181000);
	t.mock.timers.tick(100000);
	await wait(0);
	assert.equal((await rack.connect("a", copy.id, undefined, "two")).id, copy.id);
	rack.finishRun("a", "two");
	t.mock.timers.tick(100000);
	await wait(0);
	assert.equal((await rack.connect("a", original.id, "light", "three")).id, copy.id);
	rack.finishRun("a", "three");
	t.mock.timers.tick(179999);
	await wait(0);
	assert.deepEqual(events, ["boot light"]);
	t.mock.timers.tick(1);
	await wait(0);
	assert.deepEqual(events, ["boot light", "stop light"]);
});

test("an explicit standard run can reclaim its own released UI copy's slot, never its profile", async (t) => {
	const { rack, original, copy, events } = phonePair();
	t.after(() => rack.close());
	await rack.connect("a", original.id, "light", "one");
	rack.release("a", copy.id, "one");
	await assert.rejects(rack.connect("b", original.id, "standard", "alien"));
	assert.deepEqual(events, ["boot light"]);
	const stock = await rack.connect("a", original.id, "standard", "final");
	assert.equal(stock.id, original.id);
	assert.equal(stock.mode, "standard");
	assert.deepEqual(events, ["boot light", "stop light", "boot standard"]);
});

test("never preempt a busy, manually started, transferred or human-controlled light iPhone", async (t) => {
	for (const scenario of ["active", "watching", "manual", "takeover", "transferred", "external"]) {
		const { rack, original, copy, person, events } = phonePair();
		t.after(() => rack.close());
		const p = person();
		if (scenario === "external") copy.on = true;
		if (scenario === "manual") await rack.start(original.id, "light");
		else await rack.connect("a", original.id, "light", "one");
		if (scenario !== "active") rack.finishRun("a", "one");
		if (scenario === "watching") await rack.watch(p, copy.id);
		if (scenario === "takeover") {
			await rack.watch(p, copy.id);
			rack.control(p, true);
			rack.leave(p);
		}
		if (scenario === "transferred") {
			await rack.connect("b", copy.id, undefined, "other");
			rack.finishRun("b", "other");
		}
		if (scenario === "external") await rack.connect("a", original.id, "standard", "next");
		else await assert.rejects(rack.connect("a", original.id, "standard", "next"));
		assert.ok(!events.includes("stop light"), scenario);
	}
});

test("a missing or reserved original and a refused boot never evict the UI phone", async (t) => {
	for (const reason of ["different", "busy", "capacity"]) {
		const { rack, system, original, events } = phonePair();
		t.after(() => rack.close());
		await rack.connect("a", original.id, "light", "ui");
		rack.finishRun("a", "ui");
		system.claimedElsewhere = (key) => reason === "busy" && key === original.id;
		system.overloaded = () => reason === "capacity";
		const target = reason === "different" ? "ios:unrelated" : original.id;
		await assert.rejects(rack.connect("a", target, "standard", "final"));
		assert.deepEqual(events, ["boot light"]);
	}
});

test("a stale handoff cannot shut down a reconnected iPhone or outlive cancellation", async (t) => {
	for (const cancel of [true, false]) {
		const { rack, system, original, copy, events } = phonePair();
		t.after(() => rack.close());
		await rack.connect("a", original.id, "light", "one");
		rack.finishRun("a", "one");
		const check = Promise.withResolvers<number>();
		const entered = Promise.withResolvers<void>();
		system.pressure = () => {
			entered.resolve();
			return check.promise;
		};
		const swap = rack.connect("a", original.id, "standard", "switch");
		await entered.promise;
		if (cancel) rack.finishRun("a", "switch");
		else await rack.connect("a", copy.id, undefined, "more");
		check.resolve(1);
		await assert.rejects(swap);
		assert.deepEqual(events, ["boot light"]);
	}
});

test("memory pressure can end a light iPhone's longer idle period immediately", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const { rack, original, events, low } = phonePair();
	t.after(() => rack.close());
	await rack.connect("a", original.id, "light");
	rack.finishRun("a", "a");
	low();
	t.mock.timers.tick(1500);
	await wait(0);
	assert.deepEqual(events, ["boot light", "stop light"]);
});
