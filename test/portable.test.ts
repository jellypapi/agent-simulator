import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Agent, projectFor, tools } from "../plugins/agent-simulator/agent.ts";
import { claimDevice, claimedElsewhere, claimPreview } from "../plugins/agent-simulator/core/lease.ts";
import type { Unit } from "../plugins/agent-simulator/core/machine.ts";
import { Rack, type System } from "../plugins/agent-simulator/core/rack.ts";
import { StdioSession } from "../plugins/agent-simulator/server.ts";

const id = "android:solo";
const root = new URL("../plugins/agent-simulator/", import.meta.url);
function sim() {
	const unit: Unit = {
		id,
		key: "solo",
		name: "QA",
		platform: "android",
		android: { serial: "emulator-5554", pid: 21, file: "fake" },
		mode: "standard",
		runtime: "36",
		on: true,
		booting: false,
	};
	const events: string[] = [];
	const system: System = {
		idle: 9000,
		overloaded: () => false,
		pressure: async () => 1,
		inventory: async () => ({ units: [unit], probes: new Map([[id, { identity: "1:1", bytes: 1 }]]), problems: [] }),
		startDevice: async (d, mode, _signal, before) => {
			before?.(d.id);
			unit.on = true;
			events.push("start");
			return { unit: { ...unit, mode }, identity: "1:1" };
		},
		stopDevice: async () => {
			unit.on = false;
			events.push("stop");
		},
		orientation: async () => 0,
		screenshot: async () => Buffer.from("test png"),
		stream: () => ({ slow: false, start() {}, close() {}, setRotation() {}, tune() {} }),
		input: () => ({
			send: async (g) => {
				events.push(g.kind);
			},
			close: () => {},
		}),
	};
	const rack = new Rack(system);
	const agent = new Agent(rack);
	const call = (name: string, args: Record<string, unknown> = {}) =>
		agent.call(name, args, new AbortController().signal, async () => []);
	const connect = async () => {
		const answer = await call("connect", { id });
		assert.ok("structuredContent" in answer);
		const lease = answer.structuredContent.lease;
		assert.equal(answer.structuredContent.serial, "emulator-5554");
		assert.equal(typeof lease, "string");
		return { id, lease };
	};
	return { agent, rack, system, unit, events, call, connect };
}
function work() {
	const dir = mkdtempSync(join(tmpdir(), "pi-roam-simulator-portable."));
	return { dir, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("one self-contained Agent Plugins package, two catalogs and the native Pi entry", () => {
	const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
	const standard = json("plugin.json"),
		pi = json("../../plugin.json");
	assert.equal(standard.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
	assert.equal(standard.license, "MIT");
	assert.equal(pi.name, "ruah.simulator");
	assert.ok(pi.requires.includes("pi.transcript"));
	const codex = json("../../.agents/plugins/marketplace.json").plugins[0],
		cursor = json("../../.cursor-plugin/marketplace.json").plugins[0];
	assert.equal(codex.name, standard.name);
	assert.equal(cursor.name, standard.name);
	assert.equal(cursor.source, codex.source.path);
	assert.equal(cursor.source, "./plugins/agent-simulator");
	const mcp = json("mcp.json").mcpServers.simulator;
	assert.deepEqual(mcp, { type: "stdio", command: "./bin/agent-simulator" });
	assert.ok(json(".mcp.json").mcpServers.simulator.command.endsWith("/bin/agent-simulator"));
	for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"])
		assert.deepEqual(readFileSync(new URL(name, root)), readFileSync(new URL(`../../${name}`, root)));
	assert.match(readFileSync(new URL("skills/device-test/SKILL.md", root), "utf8"), /^---\nname: device-test\n/);
});

test("only the current lease can act, capture and release, including after reconnect", async (t) => {
	const { connect, call, agent, events } = sim();
	t.after(() => agent.close());
	const old = await connect();
	await assert.rejects(connect);
	await call("release", old);
	const current = await connect();
	assert.notEqual(current.lease, old.lease);
	for (const name of ["release", "capture", "act"]) await assert.rejects(call(name, old));
	for (const gesture of [
		{ kind: "touch", x: 0, y: 0, phase: "down" },
		{ kind: "tap", x: -1, y: 0 },
		{ kind: "key", code: "ControlRight" },
	])
		await assert.rejects(call("act", { ...current, gesture }));
	await call("act", { ...current, gesture: { kind: "tap", x: 0.25, y: 0.5 } });
	assert.deepEqual(events, ["tap"]);
	assert.deepEqual((await call("capture", current)).content, [
		{ type: "image", mimeType: "image/png", data: Buffer.from("test png").toString("base64") },
	]);
	await call("release", current);
	await assert.rejects(call("capture", current));
});

test("host-controlled APK roots never fall back to cwd or tool arguments", async (t) => {
	const a = work(),
		b = work();
	t.after(a.close);
	t.after(b.close);
	const rootUrl = pathToFileURL(a.dir).href;
	for (const folders of [[], ["file:///"], ["https://example.org/project"], [rootUrl, pathToFileURL(b.dir).href]])
		await assert.rejects(projectFor("own.apk", folders, ""));
	await assert.rejects(projectFor(join(b.dir, "other.apk"), [rootUrl], ""));
	assert.equal(await projectFor("own.apk", [rootUrl], ""), await projectFor(join(a.dir, "own.apk"), [], a.dir));
	const { agent, call } = sim();
	t.after(() => agent.close());
	for (const args of [
		{ apk: "own.apk" },
		{ apk: "own.apk", ownBuild: false },
		{ apk: "own.apk", ownBuild: true, folder: a.dir },
		{ id, webView: true },
		{ id, ownBuild: true },
		{ id, viewer: "yes" },
		{ apk: "own.apk", id, ownBuild: true },
	])
		await assert.rejects(call("connect", args));
});

test("machine locks cover other processes, same-process contenders and crash cleanup", (t) => {
	const { dir, close } = work();
	t.after(close);
	const child = (query: string) => {
		const result = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`import {claimDevice,claimedElsewhere} from ${JSON.stringify(new URL("core/lease.ts", root).href)};
		const dir=${JSON.stringify(dir)},id=${JSON.stringify(id)}; ${query}`,
			],
			{ encoding: "utf8", timeout: 6000 },
		);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	const hold = claimDevice(id, dir);
	try {
		assert.equal(claimedElsewhere(id, dir), true);
		assert.throws(() => claimDevice(id.toUpperCase(), dir));
		assert.equal(
			child("console.log(claimedElsewhere(id,dir));try{claimDevice(id,dir);process.exit(9)}catch{}"),
			"true",
		);
	} finally {
		hold();
	}
	child("claimDevice(id,dir);process.exit(0)");
	const again = claimDevice(id, dir);
	again();
	assert.equal(claimedElsewhere(id, dir), false);
	const alias = join(dir, "alias");
	symlinkSync(dir, alias);
	assert.throws(() => claimDevice(id, alias));
	const wrong = join(dir, "not-a-folder");
	writeFileSync(wrong, "");
	assert.throws(() => claimDevice(id, wrong));
});

test("preview slots are shared, bounded and reusable after shutdown", (t) => {
	const { dir, close } = work();
	t.after(close);
	const held = [claimPreview(dir), claimPreview(dir), claimPreview(dir)];
	try {
		assert.throws(() => claimPreview(dir));
		held[1]();
		held[1] = claimPreview(dir);
		assert.throws(() => claimPreview(dir));
	} finally {
		for (const release of held) release();
	}
});

test("Pi and portable sessions cannot steal a station; keep lock until owned shutdown", async (t) => {
	const { dir, close } = work();
	t.after(close);
	const a = sim(),
		b = sim();
	for (const x of [a, b]) {
		x.system.claimDevice = (key) => claimDevice(key, dir);
		x.system.claimedElsewhere = (key) => claimedElsewhere(key, dir);
	}
	t.after(() => b.agent.close());
	a.unit.on = false;
	const stop = a.system.stopDevice;
	a.system.stopDevice = async (owned) => {
		if (claimedElsewhere(id, dir)) a.events.push("guarded");
		await stop(owned);
	};
	const answer = await a.call("connect", { id, start: "light" });
	assert.ok("structuredContent" in answer);
	await a.call("release", { id, lease: answer.structuredContent.lease });
	assert.throws(() => claimDevice("boot:android", dir));
	await b.rack.refresh(true);
	assert.equal(b.rack.devices("pi")[0].agent, "other");
	await assert.rejects(b.rack.connect("pi", id));
	await a.agent.close();
	assert.deepEqual(a.events, ["start", "guarded", "stop"]);
	assert.equal(claimedElsewhere("boot:android", dir), false);
	await b.rack.connect("pi", id);
	b.rack.finishRun("pi", "pi");
	assert.equal(claimedElsewhere(id, dir), false);
});

test("stdio initializes once, advertises the five tools and bounds capabilities", async () => {
	const { agent } = sim(),
		replies: unknown[] = [];
	const rpc = new StdioSession((x) => replies.push(x), agent);
	const send = async (method: string, id?: number, params?: unknown) => {
		await rpc.receive(JSON.stringify({ jsonrpc: "2.0", method, id, params }));
		return replies.at(-1);
	};
	await send("tools/list", 0);
	assert.deepEqual(replies.pop(), { id: 0, jsonrpc: "2.0", error: { code: -32002, message: "Not initialized" } });
	await send("initialize", 1, { protocolVersion: "2025-06-18", capabilities: {} });
	await send("notifications/initialized");
	assert.deepEqual(await send("tools/list", 2), { jsonrpc: "2.0", id: 2, result: { tools } });
	assert.deepEqual(
		tools.map((t) => t.name),
		["list", "connect", "act", "capture", "release"],
	);
	await send("tools/call", 3, { name: "connect", arguments: { id } });
	assert.ok(!JSON.stringify(replies.at(-1)).includes("isError"));
	await send("tools/call", 4, { name: "capture", arguments: { id, lease: "wrong" } });
	assert.match(JSON.stringify(replies.at(-1)), /isError/);
	await rpc.close();
	await assert.rejects(agent.call("list", {}, new AbortController().signal, async () => []));
});

test("cancel a pending capture: revoke the lease and never deliver the late PNG", async () => {
	const { system, agent, connect, call } = sim(),
		messages: string[] = [];
	const rpc = new StdioSession((x) => messages.push(JSON.stringify(x)), agent);
	await rpc.receive(
		JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
	);
	await rpc.receive(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
	const lease = await connect(),
		gate = Promise.withResolvers<Buffer>();
	system.screenshot = () => gate.promise;
	const request = rpc.receive(
		JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "capture", arguments: lease } }),
	);
	await rpc.receive(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } }));
	gate.resolve(Buffer.from("late"));
	await request;
	assert.match(messages.at(-1) ?? "", /-32800/);
	assert.ok(!messages.some((m) => m.includes("image/png")));
	await assert.rejects(call("capture", lease));
	await rpc.close();
});

test("portable viewer is opt-in; handoff blocks agent input/capture, even across release", async (t) => {
	const { rack, unit, events } = sim();
	const peer = { session: "helper", alive: () => true, tell() {}, draw() {} };
	let open = false,
		manual = false;
	const client = new Agent(rack, () => ({
		get controlled() {
			return manual;
		},
		async open() {
			open = true;
			await rack.watch(peer, unit.id);
		},
		close() {
			open = false;
			rack.leave(peer);
		},
	}));
	t.after(() => client.close());
	const invoke = (name: string, data: Record<string, unknown>) =>
		client.call(name, data, new AbortController().signal, async () => []);
	const v = await invoke("connect", { id, viewer: true });
	assert.ok("structuredContent" in v && v.structuredContent.viewer && open);
	const lease = { id, lease: v.structuredContent.lease };
	manual = true;
	rack.control(peer, true);
	await assert.rejects(invoke("capture", lease));
	await assert.rejects(invoke("act", { ...lease, gesture: { kind: "tap", x: 0.5, y: 0.5 } }));
	await invoke("release", lease);
	await assert.rejects(invoke("connect", { id }));
	await rack.act(peer, { kind: "tap", x: 0.5, y: 0.5 });
	assert.ok(events.includes("tap"));
	rack.control(peer, false);
	manual = false;
	await invoke("connect", { id });
	assert.equal(open, false);
	assert.equal(rack.devices("helper")[0].viewers, 0);
});

test("launch the standalone stdio entry without Pi; ping, discover and reject malformed access", () => {
	const requests = [
		{ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } },
		{ method: "notifications/initialized" },
		{ id: 2, method: "ping" },
		{ id: 3, method: "tools/list" },
		{ id: 4, method: "tools/call", params: { name: "capture", arguments: { id, lease: "old" } } },
	];
	const result = spawnSync(fileURLToPath(new URL("bin/agent-simulator", root)), [], {
		cwd: tmpdir(),
		encoding: "utf8",
		timeout: 10000,
		input: `${requests.map((x) => JSON.stringify({ jsonrpc: "2.0", ...x })).join("\n")}\n`,
	});
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout
		.trim()
		.split("\n")
		.map((s) => JSON.parse(s));
	assert.deepEqual(
		lines.map((x) => x.id),
		[1, 2, 3, 4],
	);
	assert.equal(lines[0].result.serverInfo.name, "agent-simulator");
	assert.deepEqual(
		lines[2].result.tools.map((x: { name: string }) => x.name),
		tools.map((x) => x.name),
	);
	assert.equal(lines[3].result.isError, true);
});
