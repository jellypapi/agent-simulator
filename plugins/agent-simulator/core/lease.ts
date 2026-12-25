// A local OS lock, not a database of sessions. Each SQLite file stays empty:
// BEGIN EXCLUSIVE takes a kernel lock without a daemon, PID file or stale-lock
// deletion. SQLite also arbitrates two connections in one process.
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOME, Notice, user } from "./machine.ts";

const folder = join(HOME, ".local", "state", "agent-simulator", "leases");
const path = (dir: string, key: string) => join(dir, `${Buffer.from(key.toLowerCase()).toString("hex")}.lock`);
class Busy extends Notice {}
export function claimDevice(key: string, dir = folder) {
	let db: DatabaseSync | undefined;
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const info = lstatSync(dir);
		if (!info.isDirectory() || info.uid !== user || info.mode & 0o077) throw new Error();
		const file = path(dir, key);
		// Opening then closing an existing file here could drop another
		// SQLite connection's POSIX locks in the same process.
		try {
			closeSync(
				openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600),
			);
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
		}
		const st = lstatSync(file);
		if (!st.isFile() || st.uid !== user || st.nlink !== 1 || st.mode & 0o077 || st.size !== 0) throw new Error();
		db = new DatabaseSync(file);
		db.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
		return () => {
			db?.close();
			db = undefined;
		};
	} catch (error) {
		db?.close();
		if (error instanceof Error && "errcode" in error && error.errcode === 5)
			throw new Busy("다른 앱이 같은 기기 또는 실행 슬롯을 사용 중이에요. 작업과 대기가 끝날 때까지 기다려 주세요.");
		throw new Notice("기기 잠금을 확인하지 못했어요. 로컬 상태 폴더의 권한을 확인해 주세요.");
	}
}

// The session-private APK supervisor must not multiply a per-process
// preview limit by the number of connected hosts.
export function claimPreview(dir = folder) {
	for (let i = 0; i < 3; i++) {
		try {
			return claimDevice(`preview:${i}`, dir);
		} catch (e) {
			if (!(e instanceof Busy)) throw e;
		}
	}
	throw new Notice("미리보기 3개가 실행 중이에요. 다른 미리보기를 닫고 다시 시도해 주세요.");
}

// Advisory inventory only. Always acquire the exclusive lock before use.
export function claimedElsewhere(key: string, dir = folder) {
	const file = path(dir, key);
	if (!existsSync(file)) return false;
	let db: DatabaseSync | undefined;
	try {
		const info = lstatSync(file);
		if (!info.isFile() || info.uid !== user || info.nlink !== 1 || info.mode & 0o077 || info.size !== 0) return true;
		db = new DatabaseSync(file, { readOnly: true });
		db.exec("PRAGMA schema_version");
		return false;
	} catch {
		return true;
	} finally {
		db?.close();
	}
}
