import assert from "node:assert/strict";
import { test } from "node:test";
import { packet } from "../display.ts";
import { androidFocus, registerAndroid } from "../plugins/agent-simulator/core/devices.ts";
import { bytes, field, fields, shape } from "../plugins/agent-simulator/core/grpc.ts";
import { native } from "../plugins/agent-simulator/core/input.ts";
import type { Unit } from "../plugins/agent-simulator/core/machine.ts";
import { MJPEG } from "../plugins/agent-simulator/core/stream.ts";
import { parseClient, supportsLightPhone, validGesture, validId } from "../plugins/agent-simulator/core/wire.ts";

test("only known iOS runtimes with persistent light profiles are eligible", () => {
	for (const v of ["iOS 18.5", "iOS 18.10", "iOS 26", "iOS 27.2.1"]) assert.ok(supportsLightPhone(v));
	for (const v of ["iOS 17.6", "iOS 18", "iOS 18.4.1", "Android 27", "iOS 27 beta", ""])
		assert.ok(!supportsLightPhone(v));
});

test("headless Android discovery never guesses a serial or overwrites an existing endpoint", () => {
	const unit = (): Unit => ({
		id: "android:demo",
		platform: "android",
		key: "demo",
		name: "demo",
		mode: "standard",
		runtime: "API 36",
		on: false,
		booting: false,
	});
	const a = unit();
	registerAndroid(a, 12, 5554, "official");
	registerAndroid(a, 12, 0, "supplement");
	assert.equal(a.android?.file, "official");
	registerAndroid(a, 14, 5556, "other");
	assert.equal(a.android, undefined);
	assert.equal(a.booting, true);
	const b = unit();
	registerAndroid(b, 12, 0, "no port");
	assert.equal(b.on, false);
	assert.equal(b.booting, true);
	const c = unit();
	registerAndroid(c, 99, 5560, "headless");
	assert.equal(c.android?.serial, "emulator-5560");
	assert.equal(c.on, true);
});
test("a boot flag or a focused ANR dialog alone is not a ready Android device", () => {
	assert.equal(androidFocus(""), "waiting");
	assert.equal(androidFocus("mCurrentFocus=null"), "waiting");
	assert.equal(
		androidFocus("mCurrentFocus=Window{1abc u0 Application Not Responding: com.android.systemui}"),
		"blocked",
	);
	assert.equal(androidFocus("mCurrentFocus=Window{a31 u0 com.android.launcher3/.Launcher}"), "ready");
});

test("wire: reject network targets, malformed coordinates & arbitrary key names", () => {
	for (const s of ["127.0.0.1", "android:../etc", "ios:foo", "android:-avd", "android:1\nx", null])
		assert.equal(validId(s), false);
	assert.ok(validId("android:Pixel_6_API-36"));
	assert.ok(validId("ios:000C49A3-57B8-4B2D-B645-3EC36EDA5F5F"));
	for (const bad of [
		null,
		{},
		{ kind: "watch", id: "/tmp/target" },
		{ kind: "start", id: "android:test", mode: "force" },
		{ kind: "exec" },
		{ kind: "input", gesture: { kind: "tap", x: 1.1, y: 0 } },
		{ kind: "ack", seq: -1 },
	])
		assert.equal(parseClient(bad), undefined);
	for (const bad of [
		{ kind: "tap", x: NaN, y: 1 },
		{ kind: "swipe", x: 0, y: 0, to: { x: 1, y: 1 }, ms: 9000 },
		{ kind: "key", code: "KeyA;id", shift: false },
		{ kind: "text", text: "a".repeat(2049) },
		{ kind: "touch", phase: "bad", x: 0, y: 0 },
	])
		assert.equal(validGesture(bad), false);
	assert.ok(validGesture({ kind: "touch", phase: "up", x: 1, y: 0 }));
});
test("framing: no dependency on transport splits, discard multipart metadata", () => {
	const jpeg = Buffer.from([0xff, 0xd8, 13, 10, 13, 10, 0xff, 0xd9]);
	const pair = Buffer.concat([
		Buffer.from("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 8\r\n\r\n"),
		jpeg,
		Buffer.from("\r\n"),
	]);
	const wire = Buffer.concat([
		Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\r\n"),
		pair,
		pair,
	]);
	for (let n = 1; n <= wire.length; n++) {
		const parser = new MJPEG(),
			out: Buffer[] = [];
		for (let i = 0; i < wire.length; i += n) parser.feed(wire.subarray(i, i + n), (v) => out.push(v));
		assert.deepEqual(out, [jpeg, jpeg]);
	}
	assert.throws(() => new MJPEG().feed(Buffer.from("Content-Length: 300000000\r\n\r\n"), () => {}));
	assert.throws(() => new MJPEG().feed(Buffer.alloc(2500), () => {}));
});
test("emulator control: handle tags and rotation, reject overflow before mapping", () => {
	const fmt = (w: number, h: number) =>
		Buffer.from(bytes(1, [...field(1, 1), ...bytes(2, field(1, 3)), ...field(3, w), ...field(4, h)]));
	assert.deepEqual(shape(fmt(540, 1200)), { width: 540, height: 1200, rotation: 3 });
	assert.throws(() => shape(fmt(6000, 10)));
	assert.throws(() => shape(fmt(2500, 2500)));
	assert.throws(() => fields(Buffer.from([10, 3, 1])));
	assert.throws(() => fields(Buffer.from([128, 128, 128])));
	assert.equal(fields(Buffer.from(field(2, 4095))).get(2), 4095);
});
test("native touch uses the inverse of preview rotation", () => {
	const p = { x: 0.125, y: 0.25 };
	assert.deepEqual(native(p, 0), p);
	assert.deepEqual(native(p, 1), { x: 0.25, y: 0.875 });
	assert.deepEqual(native(p, 2), { x: 0.875, y: 0.75 });
	assert.deepEqual(native(p, 3), { x: 0.75, y: 0.125 });
});
test("preview and PNG captures are distinct packets with network byte order", async () => {
	assert.equal(packet(new ArrayBuffer(5)), undefined);
	assert.equal(packet(new Uint8Array([10, 0, 0, 0, 0, 2, 1]).buffer), undefined);
	const frame = packet(new Uint8Array([2, 1, 0, 0, 1, 3, 3, 2, 1]).buffer);
	assert.equal(frame?.seq, 259);
	assert.equal(frame.turn, 1);
	assert.equal(frame.blob.type, "image/png");
	assert.deepEqual([...new Uint8Array(await frame.blob.arrayBuffer())], [3, 2, 1]);
});
