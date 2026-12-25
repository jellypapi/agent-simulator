import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	ApkWriter,
	checkApk,
	localBuild,
	runtimeFile,
	validateSize,
} from "../plugins/agent-simulator/core/apk-files.ts";
import { apkCommand, jpegPacket } from "../plugins/agent-simulator/core/apk-protocol.ts";
import {
	APK_CHUNK,
	APK_LIMIT,
	APK_PICKER,
	apkLabel,
	parseClient,
	validId,
} from "../plugins/agent-simulator/core/wire.ts";

async function sandbox(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "pi-roam-simulator-apk-test-"));
	t.after(async () => rm(dir, { recursive: true, force: true }));
	return dir;
}
// Inert, empty ZIP members for parser tests only. Never run an APK in CI.
function archive(names: string[], inflate = 0) {
	const local: Buffer[] = [],
		table: Buffer[] = [];
	let pos = 0;
	for (const name of names) {
		const n = Buffer.byteLength(name);
		const row = Buffer.alloc(30 + n);
		row.writeUInt32LE(0x04034b50);
		row.writeUInt16LE(n, 26);
		row.write(name, 30);
		local.push(row);
		const item = Buffer.alloc(46 + n);
		item.writeUInt32LE(0x02014b50);
		item.writeUInt32LE(inflate, 24);
		item.writeUInt16LE(n, 28);
		item.writeUInt32LE(pos, 42);
		item.write(name, 46);
		table.push(item);
		pos += row.length;
	}
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50);
	end.writeUInt16LE(names.length, 8);
	end.writeUInt16LE(names.length, 10);
	end.writeUInt32LE(Buffer.concat(table).length, 12);
	end.writeUInt32LE(pos, 16);
	return Buffer.concat([...local, ...table, end]);
}
const names = ["AndroidManifest.xml", "classes.dex"];
test("picker is never a boot target; owner attestation is mandatory, WebKit is opt-in", () => {
	const m = { kind: "apk", name: "내 화면.APK", size: APK_LIMIT, ownBuild: true };
	assert.ok(parseClient(m));
	assert.ok(parseClient({ ...m, webView: true }));
	for (const patch of [
		{ size: 0 },
		{ size: -1 },
		{ size: 2.5 },
		{ size: APK_LIMIT + 1 },
		{ size: NaN },
		{ ownBuild: 1 },
		{ ownBuild: false },
		{ ownBuild: undefined },
		{ webView: "true" },
	])
		assert.equal(parseClient({ ...m, ...patch }), undefined);
	for (const name of [
		null,
		{},
		".apk",
		"p.aab",
		"../a.apk",
		"a/b.apk",
		"bad\u0000.apk",
		"a\n.apk",
		"foo\\bar.apk",
		"spoof\u202e.apk",
		`${"x".repeat(252)}.apk`,
	]) {
		assert.ok(!apkLabel(name));
		assert.ok(!parseClient({ ...m, name }));
	}
	assert.ok(!validId(APK_PICKER));
	const id = "apk:88112233-4567-4396-ab89-112299110000";
	assert.ok(validId(id));
	assert.ok(!parseClient({ kind: "start", id, mode: "light" }));
	assert.ok(parseClient({ kind: "watch", id }));
	assert.ok(!parseClient({ kind: "start", id: "android:qa", mode: "preview" }));
	for (const value of [-1, 0, Infinity, APK_LIMIT + 1]) assert.throws(() => validateSize(value));
});
test("local builds must be single regular files under the actual session root", async (t) => {
	const dir = await sandbox(t),
		root = join(dir, "here");
	await mkdir(root);
	const outside = join(dir, "other.apk"),
		inside = join(root, "okay.apk");
	await writeFile(outside, "no");
	await symlink(outside, join(root, "bad.apk"));
	await link(outside, join(root, "hard.apk"));
	await mkdir(join(root, "folder.apk"));
	for (const name of ["../other.apk", outside, "missing.apk", "bad.apk", "hard.apk", "folder.apk", "bad\0.apk"])
		await assert.rejects(localBuild(root, name));
	await writeFile(inside, archive(names));
	for (const name of ["okay.apk", inside]) {
		const build = await localBuild(root, name);
		try {
			assert.equal(build.size, archive(names).length);
			assert.equal(build.name, "okay.apk");
		} finally {
			await build.file.close();
		}
	}
});
test("ZIP index is bounded and requires a single manifest, dex and a compatible native ABI", async (t) => {
	const file = join(await sandbox(t), "test.apk");
	for (const zip of [archive(names), archive([...names, "lib/arm64-v8a/test.so", "lib/x86_64/test.so"])]) {
		await writeFile(file, zip);
		await checkApk(file);
	}
	const corrupt = archive(names);
	corrupt.writeUInt32LE(0xffffffff, corrupt.length - 10);
	const encrypted = archive(names);
	encrypted.writeUInt16LE(1, encrypted.indexOf(Buffer.from("504b0102", "hex")) + 8);
	const invalid = [
		Buffer.alloc(1024),
		corrupt,
		encrypted,
		archive(names).subarray(2),
		archive(names).subarray(0, -1),
		archive(names, 2 ** 31),
		archive(names.slice(1)),
		archive(names.slice(0, 1)),
		...[
			"../file",
			"/root",
			"assets/../../other",
			"assets\\x",
			"classes.dex",
			"AndroidManifest.xml",
			"lib/x86_64/unsupported.so",
		].map((extra) => archive([...names, extra])),
	];
	for (const data of invalid) {
		await writeFile(file, data);
		await assert.rejects(checkApk(file));
	}
});
test("upload writes exactly one slice per ACK, no parallel/extra/partial writes; early cancellation", async (t) => {
	const dir = await sandbox(t);
	const path = join(dir, "sink.apk");
	const head = Buffer.alloc(APK_CHUNK);
	head.writeUInt32LE(0x04034b50);
	const last = Buffer.from("end");
	const writer = new ApkWriter(await open(path, "wx"), head.length + last.length);
	try {
		await assert.rejects(writer.append(head.subarray(0, 10)));
		await assert.rejects(writer.append(Buffer.alloc(head.length)));
		assert.equal(writer.offset, 0);
		const starting = writer.append(head);
		await assert.rejects(writer.append(head));
		await starting;
		assert.ok(!writer.complete);
		assert.equal(writer.offset, head.length);
		await assert.rejects(writer.append(Buffer.alloc(4)));
		await writer.append(last);
		assert.ok(writer.complete);
		await assert.rejects(writer.append(last));
	} finally {
		await writer.close();
	}
	assert.deepEqual(await readFile(path), Buffer.concat([head, last]));
	const origin = await open(path, "r");
	const clone = new ApkWriter(await open(join(dir, "copy.apk"), "wx"), head.length + last.length);
	try {
		await assert.rejects(clone.copy(origin, AbortSignal.abort()));
		assert.equal(clone.offset, 0);
		await clone.copy(origin, new AbortController().signal);
		assert.ok(clone.complete);
	} finally {
		await origin.close();
		await clone.close();
	}
});
test("JPEG stream handles true portrait / landscape sizes independent of the preview resolution", () => {
	for (const [w, h] of [
		[1078, 2399],
		[2399, 1078],
	]) {
		const packet = Buffer.alloc(24);
		packet.writeUInt32BE((w << 16) | Math.floor(w / 2));
		packet.writeUInt32BE((h << 16) | Math.floor(h / 2), 4);
		packet.writeUInt32BE(0xffd8ffd9, 20);
		const p = jpegPacket(packet);
		assert.equal(p.width, w);
		assert.equal(p.height, h);
		assert.equal(p.bytes.length, 4);
		packet.writeUInt32BE(0, 0);
		assert.throws(() => jpegPacket(packet));
		packet.writeUInt32BE(65537, 0);
		packet.writeUInt32BE(0x01000101, 4);
		assert.throws(() => jpegPacket(packet));
		packet.writeUInt32BE(h, 4);
		packet.writeUInt16BE(0, 20);
		assert.throws(() => jpegPacket(packet));
	}
	assert.throws(() => jpegPacket(Buffer.alloc(20)));
});

test("runtime outputs reject linked, non-regular and oversized files", async (t) => {
	const dir = await sandbox(t);
	const path = join(dir, "port");
	await writeFile(path, "49321");
	assert.equal((await runtimeFile(path, 1, 8)).toString(), "49321");
	await assert.rejects(runtimeFile(path, 1, 4));
	await assert.rejects(runtimeFile(path, 6, 8));
	await assert.rejects(runtimeFile(dir, 1, 16384));
	const other = join(dir, "link");
	await symlink(path, other);
	await assert.rejects(runtimeFile(other, 1, 8));
	await link(path, join(dir, "hard"));
	await assert.rejects(runtimeFile(path, 1, 8));
});
test("preview input is limited to known commands, scales to the original pixels and preserves text as data", () => {
	const text = "  한글\r\nback\nquit\n ";
	const line = apkCommand({ kind: "text", text }, undefined, 1078, 2399);
	assert.match(line, /^type64 [\w+/]+=*$/);
	assert.equal(Buffer.from(line.slice(7), "base64").toString(), text);
	assert.equal(apkCommand({ kind: "touch", phase: "up", x: 1, y: 0.5 }, undefined, 1078, 2399), "touch up 1077 1200");
	assert.equal(apkCommand({ kind: "button", key: "rotate" }, undefined, 2399, 1078), "rotate portrait");
	assert.equal(apkCommand({ kind: "key", code: "KeyQ", shift: true }, "Q", 1078, 2399), "key Q 1 shift");
	assert.throws(() => apkCommand({ kind: "key", code: "KeyQ", shift: true }, "Q\nback", 1078, 2399));
	assert.throws(() => apkCommand({ kind: "tap", x: NaN, y: 0 }, undefined, 1078, 2399));
	assert.throws(() => apkCommand({ kind: "button", key: "home" }, undefined, 1078, 2399));
});
