// State belongs to devices, never React tabs or agents. The rack outlives a
// disconnected page. A station has one feed, one input lane and N readers.
import { availableParallelism, loadavg } from "node:os";
import { Preview } from "./apk.ts";
import { PreviewFeed } from "./apk-protocol.ts";
import { inventory, type Owned, type Probe, type Resume, startDevice, stopDevice, suspendAndroid } from "./devices.ts";
import { Input, orientation } from "./input.ts";
import { claimDevice, claimedElsewhere } from "./lease.ts";
import { checkTools, type Frame, Notice, screenshot, text, type Unit } from "./machine.ts";
import { Feed } from "./stream.ts";
import { type Device, type Gesture, type Mode, type Platform, type ServerMessage, warmMs } from "./wire.ts";

const IDLE = 180000;
export interface Peer {
	session: string;
	quiet?: boolean;
	alive(): boolean;
	tell(message: ServerMessage): void;
	draw(frame: Frame): void;
}
export interface LiveFeed {
	last?: Frame;
	readonly slow: boolean;
	start(): void;
	close(): void;
	setRotation(r: number): void;
	tune(interacting: boolean): void;
}
const system = {
	claimDevice,
	claimedElsewhere,
	suspendAndroid,
	inventory,
	startDevice,
	stopDevice,
	screenshot,
	orientation,
	// Load average includes runnable/waiting work, not just CPU%. Refuse a
	// new VM only at pronounced overload, never interrupt an existing one.
	overloaded: () => loadavg()[0] >= 4 * availableParallelism(),
	async pressure() {
		return Number(
			await text("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], 1200).catch(() => "0"),
		);
	},
	stream: (d: Unit, show: (f: Frame) => void, fail: (e: Notice) => void): LiveFeed =>
		d.preview ? new PreviewFeed(d.preview, show, fail) : new Feed(d, show, fail),
	input: (
		d: Unit,
		r: number,
		turn: (n: number) => void,
	): Pick<Input, "send" | "close"> & Partial<Pick<Input, "clean" | "prepare">> => new Input(d, r, turn),
	idle: IDLE,
};
type Optional = "suspendAndroid" | "claimDevice" | "claimedElsewhere";
export type System = Omit<typeof system, Optional> & Partial<Pick<typeof system, Optional>>;
type Station = {
	unlock?: () => void;
	unit: Unit;
	identity?: string;
	owned?: Owned;
	viewers: Set<Peer>;
	driver?: Peer;
	agent?: string;
	run?: string;
	idleUntil?: number;
	autoStarted?: boolean;
	quickCheck?: { session: string; source: string };
	napTimer?: NodeJS.Timeout;
	nap?: Promise<Resume | undefined>;
	waking?: Promise<void>;
	agentShot?: AbortController;
	feed?: LiveFeed;
	input?: ReturnType<System["input"]>;
	rotation: number;
	epoch: number;
	cool?: NodeJS.Timeout;
	warm?: NodeJS.Timeout;
	lease?: NodeJS.Timeout;
	stop?: Promise<void>;
	failedStop?: boolean;
};
export class Rack {
	#sys: System;
	#peers = new Set<Peer>();
	#stations = new Map<string, Station>();
	#devices = new Map<string, Unit>();
	#probes = new Map<string, Probe>();
	#missing: string[] = [];
	#busy = new Set<string>();
	#opening = new Map<Platform, string>();
	#refresh?: Promise<void>;
	#readAt = 0;
	#powerRevision = 0;
	#pulse?: NodeJS.Timeout;
	#pressureTimer?: NodeJS.Timeout;
	#pending = new Set<{ session: string; run: string; controller: AbortController }>();
	#gone = new AbortController();
	constructor(sys: System = system) {
		this.#sys = sys;
	}
	get missing() {
		return [...this.#missing];
	}
	get closed() {
		return this.#gone.signal.aborted;
	}
	add(peer: Peer) {
		this.#peers.add(peer);
		if (!this.#pulse)
			this.#pulse = setInterval(() => {
				// A parked automatic pane needs only lease/stop notifications. Do
				// not keep running simctl and process probes on its behalf.
				if ([...this.#peers].some((p) => !p.quiet)) void this.refresh().catch(() => {});
			}, 12000);
	}
	remove(peer: Peer) {
		this.#peers.delete(peer);
		this.leave(peer);
		if (!this.#peers.size) {
			clearInterval(this.#pulse);
			this.#pulse = undefined;
		}
	}
	async refresh(force = false) {
		if (this.closed) return;
		if (this.#refresh) return this.#refresh;
		if (!force && Date.now() - this.#readAt < 850) return;
		this.#refresh = this.#scan().finally(() => {
			this.#refresh = undefined;
		});
		return this.#refresh;
	}
	async #scan(): Promise<void> {
		const revision = this.#powerRevision;
		const [{ units, probes, problems }] = await Promise.all([
			this.#sys.inventory(),
			...[...this.#stations.values()].map((s) => s.unit.preview?.measure().catch(() => {})),
		]);
		if (this.closed) return;
		// The OS can answer an earlier inventory request after a boot/stop
		// has completed. It must not retire the new owner or revive a stale one.
		if (revision !== this.#powerRevision) return this.#scan();
		this.#devices = new Map(units.map((u) => [u.id, u]));
		for (const s of this.#stations.values()) if (s.unit.preview) this.#devices.set(s.unit.id, s.unit);
		this.#probes = probes;
		this.#busy.clear();
		if (this.#sys.claimedElsewhere)
			for (const unit of units) {
				if (!this.#stations.has(unit.id) && this.#sys.claimedElsewhere(unit.id)) this.#busy.add(unit.id);
			}
		this.#missing = [...checkTools(), ...problems];
		for (const s of this.#stations.values()) {
			const unit = this.#devices.get(s.unit.id);
			const stamp = probes.get(s.unit.id)?.identity;
			if (s.stop || this.#opening.get(s.unit.platform) === s.unit.id) continue;
			const failed =
				problems.includes(s.unit.platform === "ios" ? "Xcode" : "Android") || problems.includes("메모리 측정");
			if (!failed && (!unit?.on || (s.identity && stamp && s.identity !== stamp))) {
				s.owned?.disarm?.();
				this.#retire(s, "기기가 꺼졌거나 다시 시작됐어요.");
			}
		}
		this.#readAt = Date.now();
		this.#announce();
	}
	devices(session: string, run?: string): Device[] {
		return [...this.#devices.values()]
			.filter((d) => !d.preview || d.preview.session === session)
			.map((d) => {
				const s = this.#stations.get(d.id);
				return {
					id: d.id,
					name: d.name,
					platform: d.platform,
					runtime: d.runtime,
					state: s?.stop
						? "stopping"
						: d.booting || this.#opening.get(d.platform) === d.id
							? "starting"
							: d.on
								? "on"
								: "off",
					owned: !!s?.owned,
					mode: s?.owned?.unit.mode ?? d.mode,
					...(d.preview ? { webView: d.preview.webView } : {}),
					memory: d.preview?.memory ?? this.#probes.get(d.id)?.bytes,
					viewers: s?.viewers.size ?? 0,
					agent: !s?.agent
						? this.#busy.has(d.id)
							? "other"
							: "none"
						: s.agent === session && (run === undefined || s.run === run)
							? "mine"
							: "other",
					idleUntil: s?.idleUntil,
				};
			});
	}
	list(peer: Peer) {
		const devices = this.devices(peer.session);
		peer.tell({
			kind: "list",
			devices,
			preferred: devices.find((d) => d.agent === "mine")?.id ?? devices.find((d) => d.mode === "preview")?.id,
			missing: this.#missing,
		});
	}
	#announce() {
		for (const peer of this.#peers) this.list(peer);
	}
	#get(id: string) {
		const unit = this.#devices.get(id);
		if (!unit) throw new Notice("목록에 없는 기기예요. 새로고침해 주세요.");
		return unit;
	}
	#station(id: string, session?: string, held?: () => void): Station {
		const unit = this.#get(id);
		if (unit.preview && (unit.preview.session !== session || unit.preview.closed))
			throw new Notice("이 세션의 APK 미리보기가 아니에요.");
		if (!unit.on || this.#opening.get(unit.platform) === id) throw new Notice("기기가 아직 준비되지 않았어요.");
		let s = this.#stations.get(id);
		if (s?.stop) throw new Notice("기기를 끄고 있어요.");
		if (!s) {
			const unlock = unit.preview ? undefined : (held ?? this.#sys.claimDevice?.(id));
			this.#busy.delete(id);
			s = { unit, unlock, viewers: new Set(), rotation: 0, epoch: 0, identity: this.#probes.get(id)?.identity };
			this.#stations.set(id, s);
		}
		return s;
	}
	async #capacity() {
		if (this.#sys.overloaded())
			throw new Notice("맥에 실행을 기다리는 작업이 많아요. 켜진 기기를 쓰거나 잠시 뒤 다시 시도해 주세요.");
		if ((await this.#sys.pressure()) >= 2)
			throw new Notice("맥의 메모리가 부족해요. 켜진 기기를 쓰거나 다른 작업이 끝난 뒤 다시 시도해 주세요.");
		if (this.closed) throw new Notice("연결이 끊어졌어요.");
	}
	async prepare(
		session: string,
		source: ({ name: string; size: number } | { folder: string; path: string }) & { webView?: boolean },
		signal: AbortSignal,
	) {
		await this.#capacity();
		signal.throwIfAborted();
		for (const s of this.#stations.values()) {
			if (s.unit.preview?.session !== session) continue;
			if (s.viewers.size || s.agent || s.driver) throw new Notice("이 세션의 APK 미리보기를 먼저 종료해 주세요.");
			await this.#powerOff(s);
		}
		const cancel = AbortSignal.any([signal, this.#gone.signal]);
		return "name" in source
			? Preview.prepare(session, source.name, source.size, cancel, source.webView)
			: Preview.fromPath(session, source.folder, source.path, cancel, source.webView);
	}
	async preview(app: Preview) {
		try {
			await this.#capacity();
			const target = app.id;
			const unit = await app.launch(() => {
				const s = this.#stations.get(target);
				if (!s || s.stop || s.unit.preview !== app) return;
				this.#devices.delete(target);
				this.#retire(s, "APK 미리보기가 종료됐어요. 앱을 다시 열어 주세요.");
				this.#announce();
			});
			if (this.closed || app.closed) throw new Notice("APK 미리보기가 종료됐어요.");
			this.#devices.set(target, unit);
			const s = this.#station(target, app.session);
			s.owned = { unit, identity: target };
			this.#idle(s);
			this.#announce();
			// Startup's ownership sample precedes layout. Refresh once after
			// rendering, then follow the regular inventory cadence.
			const update = setTimeout(() => {
				if (app.closed || this.closed) return;
				void app
					.measure()
					.then(() => {
						if (!app.closed) this.#announce();
					})
					.catch(() => {});
			}, 1250);
			update.unref();
			return target;
		} catch (e) {
			await app.close();
			throw e;
		}
	}
	async start(id: string, mode: Mode, signal = this.#gone.signal, session?: string) {
		if (id.startsWith("apk:")) throw new Notice("APK 미리보기는 Android 기기로 부팅할 수 없어요.");
		await this.refresh(true);
		if (this.closed) throw new Notice("연결이 끊어졌어요.");
		const unit = this.#get(id);
		const before = this.#stations.get(id);
		if (before?.stop) throw new Notice("기기를 끄고 있어요. 잠시 기다려 주세요.");
		if (unit.on && (before?.owned?.unit.mode ?? unit.mode) === mode) return unit.id;
		const model = unit.ios;
		if (model && mode === "light") {
			const copy = [...this.#devices.values()].find(
				(d) => d.ios && d.on && d.mode === "light" && d.ios.type === model.type && d.ios.runtime === model.runtime,
			);
			if (copy) return copy.id;
		}
		if (unit.booting) throw new Notice("이미 켜고 있는 기기예요.");
		if (unit.mode === "light" && mode !== "light") throw new Notice("표준 기기를 선택해 주세요.");
		if (unit.on && !(unit.ios && mode === "light")) throw new Notice("이미 켜진 기기예요. 먼저 연결해 주세요.");
		const platform = unit.platform;
		if (this.#opening.has(platform)) throw new Notice("다른 기기를 켜고 있어요. 잠시 기다려 주세요.");
		for (const station of this.#stations.values()) {
			if (station.unit.preview || station.unit.platform !== platform || !station.owned) continue;
			if (station.unit.id === id) throw new Notice("이미 다른 모드로 켜진 기기예요. 먼저 종료해 주세요.");
			throw new Notice("같은 종류의 기기를 이미 실행 중이에요. 먼저 실행한 기기를 꺼 주세요.");
		}
		let endBoot = this.#sys.claimDevice?.(`boot:${platform}`);
		let unlock: (() => void) | undefined;
		this.#opening.set(platform, id);
		this.#announce();
		try {
			await this.#capacity();
			const owned = await this.#sys.startDevice(unit, mode, signal, (target) => {
				unlock = this.#sys.claimDevice?.(target);
			});
			if (this.closed || signal.aborted) {
				await this.#sys.stopDevice(owned);
				throw new Notice("연결이 끊어졌어요.");
			}
			this.#opening.delete(platform);
			this.#powerRevision++;
			const target = owned.unit.id;
			this.#devices.set(target, owned.unit);
			const s = this.#station(target, undefined, unlock);
			unlock = undefined;
			// Preserve the one-owned-VM-per-platform budget across host
			// processes too. Existing external devices use only their own lock.
			const freeDevice = s.unlock,
				freeSlot = endBoot;
			s.unlock = () => {
				try {
					freeDevice?.();
				} finally {
					freeSlot?.();
				}
			};
			endBoot = undefined;
			s.owned = owned;
			s.identity = owned.identity;
			s.autoStarted = session !== undefined;
			if (session && unit.ios && mode === "light" && target !== id) s.quickCheck = { session, source: id };
			s.unit = owned.unit;
			this.#idle(s);
			return target;
		} finally {
			unlock?.();
			endBoot?.();
			this.#opening.delete(platform);
			this.#readAt = 0;
			this.#announce();
		}
	}
	async stop(id: string, person: Peer) {
		const s = this.#stations.get(id);
		if (!s?.owned || (s.unit.preview && s.unit.preview.session !== person.session))
			throw new Notice("이 플러그인에서 켠 기기만 끌 수 있어요.");
		if (s.agent || [...s.viewers].some((p) => p !== person))
			throw new Notice("다른 창이나 에이전트가 사용 중이에요.");
		await this.#powerOff(s);
	}
	async #powerOff(s: Station) {
		if (!s.owned) return;
		if (s.stop) return s.stop;
		const owned = s.owned;
		this.#cancelIdle(s);
		this.#halt(s);
		s.stop = this.#stopOwned(s, owned)
			.then(() => {
				this.#powerRevision++;
				this.#retire(s);
				if (s.unit.preview) this.#devices.delete(s.unit.id);
				else
					this.#devices.set(s.unit.id, {
						...s.unit,
						on: false,
						android: undefined,
						mode: s.unit.android ? "standard" : s.unit.mode,
					});
				this.#probes.delete(s.unit.id);
			})
			.catch((e) => {
				// A failed stop does not turn a managed device into an unowned one.
				// Keep the original identity, surface the problem, and allow one
				// more idle grace period for a transient CoreSimulator/ADB failure.
				s.stop = undefined;
				for (const viewer of s.viewers)
					viewer.tell({ kind: "error", fatal: true, message: "기기를 종료하지 못했어요. 상태를 확인해 주세요." });
				s.viewers.clear();
				if (!s.failedStop && !this.closed) this.#idle(s);
				s.failedStop = true;
				throw e;
			})
			.finally(() => {
				this.#readAt = 0;
				this.#announce();
			});
		this.#announce();
		return s.stop;
	}
	#retire(s: Station, why?: string) {
		this.#halt(s);
		clearTimeout(s.lease);
		this.#cancelIdle(s);
		for (const p of s.viewers) {
			if (why) p.tell({ kind: "error", fatal: true, message: why });
			else p.tell({ kind: "ready", id: "" });
		}
		s.viewers.clear();
		if (this.#stations.get(s.unit.id) === s) this.#stations.delete(s.unit.id);
		s.unlock?.();
		s.unlock = undefined;
	}
	#halt(s: Station) {
		s.agentShot?.abort();
		s.epoch++;
		s.input?.close();
		s.input = undefined;
		s.driver = undefined;
		s.feed?.close();
		s.feed = undefined;
		clearTimeout(s.cool);
	}
	async #stopOwned(s: Station, owned: Owned) {
		// A pause request may already be in flight. Serialize with it, even
		// on pressure/close, but never let a failed wake prevent shutdown.
		if (s.nap) await this.#wake(s).catch(() => {});
		await this.#sys.stopDevice(owned);
	}
	#wake(s: Station): Promise<void> {
		if (s.waking) return s.waking;
		const nap = s.nap;
		if (!nap) return Promise.resolve();
		s.waking = nap
			.then(async (resume) => {
				if (resume) await resume();
				if (s.nap === nap) s.nap = undefined;
			})
			.finally(() => {
				s.waking = undefined;
			});
		return s.waking;
	}
	#cancelIdle(s: Station) {
		clearTimeout(s.napTimer);
		clearTimeout(s.warm);
		s.warm = undefined;
		s.idleUntil = undefined;
	}
	#idle(s: Station, expired = false) {
		this.#cancelIdle(s);
		if (s.viewers.size || s.agent || s.driver || s.stop || this.closed) return;
		if (!s.owned) {
			this.#retire(s);
			return;
		}
		// A lost worker has already used its entire inactivity allowance.
		// Never stack another full warm period onto an expired lease.
		if (expired) {
			void this.#powerOff(s).catch(() => {});
			return;
		}
		const ms = Math.min(this.#sys.idle, warmMs(s.unit));
		s.idleUntil = Date.now() + ms;
		const timer = setTimeout(() => {
			if (s.warm === timer && !s.viewers.size && !s.agent && !s.driver) void this.#powerOff(s).catch(() => {});
		}, ms);
		s.warm = timer;
		if (s.autoStarted && s.owned.unit.android && this.#sys.suspendAndroid && ms > 3000) {
			const owned = s.owned,
				pause = this.#sys.suspendAndroid;
			const idle = () => !this.closed && s.warm === timer && !s.stop && !s.agent && !s.driver && !s.viewers.size;
			s.napTimer = setTimeout(() => {
				if (idle() && !s.nap) s.nap = pause(owned, idle).catch(() => undefined);
			}, 3000);
		}
		this.#checkPressure(1500);
	}
	// Only sample while there are idle owned devices. One probe for the rack;
	// do not act on a stale result after a reconnect, even a brief one.
	#checkPressure(delay: number) {
		if (this.closed || this.#pressureTimer || ![...this.#stations.values()].some((s) => s.warm)) return;
		this.#pressureTimer = setTimeout(async () => {
			const idle = [...this.#stations.values()].filter((s) => s.warm).map((s) => ({ s, epoch: s.warm }));
			const level = idle.length ? await this.#sys.pressure().catch(() => 0) : 0;
			this.#pressureTimer = undefined;
			if (this.closed) return;
			if (level >= 2) {
				for (const { s, epoch } of idle) {
					if (s.warm === epoch && s.owned && !s.stop && !s.viewers.size && !s.agent && !s.driver)
						void this.#powerOff(s).catch(() => {});
				}
			}
			this.#checkPressure(20_000);
		}, delay);
		this.#pressureTimer.unref();
	}
	#status(s: Station) {
		for (const v of s.viewers)
			v.tell({
				kind: "status",
				id: s.unit.id,
				driver: s.driver ? (s.driver === v ? "me" : "other") : s.agent ? "agent" : "free",
				slow: s.feed?.slow ?? false,
			});
	}
	#shown(peer: Peer) {
		for (const s of this.#stations.values()) if (s.viewers.has(peer)) return s;
		throw new Notice("먼저 기기에 연결해 주세요.");
	}
	watch(peer: Peer, id: string) {
		if (!peer.alive()) return;
		const s = this.#station(id, peer.session);
		if (s.viewers.has(peer)) {
			this.#status(s);
			if (s.feed?.last) peer.draw(s.feed.last);
			return;
		}
		this.leave(peer);
		this.#cancelIdle(s);
		s.viewers.add(peer);
		s.failedStop = false;
		if (s.nap)
			return this.#wake(s).then(
				() => {
					if (s.viewers.has(peer) && !s.stop && peer.alive()) this.#startFeed(s, peer);
				},
				(error) => {
					if (s.viewers.has(peer)) this.leave(peer);
					throw error;
				},
			);
		this.#startFeed(s, peer);
	}
	#startFeed(s: Station, peer: Peer) {
		const fresh = !s.feed;
		if (!s.feed) {
			let first = true;
			const feed = this.#sys.stream(
				s.unit,
				(frame) => {
					if (s.feed !== feed) return;
					if (first) {
						this.#status(s);
						first = false;
					}
					for (const reader of s.viewers) reader.draw(frame);
				},
				(err) => {
					if (s.feed !== feed) return;
					for (const v of s.viewers) v.tell({ kind: "error", fatal: true, message: err.message });
					s.viewers.clear();
					this.#halt(s);
					this.#idle(s);
					this.#announce();
				},
			);
			s.feed = feed;
			feed.setRotation(s.rotation);
			const epoch = s.epoch;
			void this.#sys
				.orientation(s.unit)
				.then((r) => {
					if (s.feed !== feed || epoch !== s.epoch) return;
					if (s.input && r !== s.rotation && s.input.clean) {
						s.input.close();
						s.input = undefined;
					}
					if (!s.input) {
						s.rotation = r;
						feed.setRotation(r);
					}
					if (s.unit.ios) this.#lane(s).prepare?.();
				})
				.catch(() => {});
		}
		this.#status(s);
		this.#announce();
		if (fresh) s.feed.start();
		else if (s.feed.last) peer.draw(s.feed.last);
	}
	leave(peer: Peer) {
		for (const s of this.#stations.values()) {
			if (!s.viewers.delete(peer)) continue;
			if (s.driver === peer) this.#drive(s, undefined);
			if (!s.viewers.size) {
				clearTimeout(s.cool);
				s.feed?.close();
				s.feed = undefined;
				if (!s.agent || s.input?.clean) {
					s.input?.close();
					s.input = undefined;
				}
			}
			this.#idle(s);
			this.#announce();
		}
	}
	#drive(s: Station, who?: Peer) {
		if (s.driver === who) return;
		if (s.input && !s.input.clean) {
			s.input.close();
			s.input = undefined;
		}
		s.agentShot?.abort();
		s.driver = who;
		if (who) s.quickCheck = undefined;
		clearTimeout(s.cool);
		s.feed?.tune(false);
		this.#status(s);
	}
	control(peer: Peer, on: boolean) {
		const s = this.#shown(peer);
		if (s.stop || (s.driver && s.driver !== peer)) throw new Notice("다른 창에서 조작하고 있어요.");
		this.#drive(s, on ? peer : undefined);
	}
	act(peer: Peer, gesture: Gesture) {
		const s = this.#shown(peer);
		if (s.driver !== peer) throw new Notice("‘직접 조작’을 먼저 켜 주세요.");
		return this.#act(s, gesture);
	}
	#act(s: Station, g: Gesture) {
		if (s.stop) throw new Notice("기기를 끄고 있어요.");
		if (s.feed) {
			clearTimeout(s.cool);
			s.feed.tune(true);
			s.cool = setTimeout(() => s.feed?.tune(false), 2200);
		}
		return this.#lane(s).send(g);
	}
	#lane(s: Station) {
		if (s.input) return s.input;
		const input = this.#sys.input(s.unit, s.rotation, (r) => {
			if (s.input === input) {
				s.rotation = r;
				s.feed?.setRotation(r);
			}
		});
		s.input = input;
		return input;
	}
	async capture(peer: Peer, signal: AbortSignal) {
		const s = this.#shown(peer);
		const bytes = await this.#sys.screenshot(s.unit, signal);
		if (!s.viewers.has(peer) || s.stop) throw new Notice("기기 연결이 바뀌었어요.");
		return { bytes, rotation: s.unit.ios ? s.rotation : 0 };
	}
	#renew(s: Station, session: string, run: string) {
		this.#cancelIdle(s);
		clearTimeout(s.lease);
		if (s.quickCheck?.session !== session) s.quickCheck = undefined;
		s.agent = session;
		s.run = run;
		s.lease = setTimeout(() => this.release(session, s.unit.id, run, true), this.#sys.idle);
	}
	// Only the session that requested a disposable UI copy can end its
	// warm period early, by explicitly booting the original for a final test.
	async #finishQuickCheck(session: string, original: string, signal: AbortSignal) {
		for (const s of this.#stations.values()) {
			const timer = s.warm;
			if (!timer || s.failedStop || s.quickCheck?.session !== session || s.quickCheck.source !== original) continue;
			await this.refresh(true);
			const target = this.#devices.get(original);
			if (!target?.ios || target.on || target.booting || this.#busy.has(original)) return;
			await this.#capacity();
			signal.throwIfAborted();
			// Reconnect, a viewer arriving, or pressure eviction cancels this exact timer.
			if (s.warm === timer && !s.stop && !s.agent && !s.driver && !s.viewers.size) await this.#powerOff(s);
			return;
		}
	}
	async connect(session: string, id: string, mode?: Mode, run = session, signal?: AbortSignal) {
		const controller = new AbortController();
		const pending = { session, run, controller };
		const cancel = AbortSignal.any([this.#gone.signal, controller.signal, ...(signal ? [signal] : [])]);
		this.#pending.add(pending);
		try {
			cancel.throwIfAborted();
			if (!mode) await this.refresh();
			if (mode === "standard") await this.#finishQuickCheck(session, id, cancel);
			cancel.throwIfAborted();
			const target = mode ? await this.start(id, mode, cancel, session) : id;
			cancel.throwIfAborted();
			const s = this.#station(target, session);
			if (s.agent && (s.agent !== session || s.run !== run)) throw new Notice("다른 세션이나 작업이 사용 중이에요.");
			if (s.driver) throw new Notice("사람이 직접 조작 중이에요. 제어를 돌려줄 때까지 기다려 주세요.");
			for (const other of this.#stations.values())
				if (other !== s && other.agent === session && other.run === run) this.release(session, other.unit.id, run);
			this.#renew(s, session, run);
			if (s.nap) {
				try {
					await this.#wake(s);
					cancel.throwIfAborted();
					if (s.agent !== session || s.run !== run || this.#stations.get(target) !== s)
						throw new Notice("기기 연결이 바뀌었어요.");
				} catch (e) {
					this.release(session, target, run);
					throw e;
				}
			}
			this.#status(s);
			this.#announce();
			if (!s.feed && !s.input) {
				const rotation = await this.#sys.orientation(s.unit).catch(() => 0);
				if (this.#stations.get(s.unit.id) !== s || s.agent !== session || s.run !== run)
					throw new Notice("기기 연결이 바뀌었어요.");
				if (cancel.aborted) {
					this.release(session, target, run);
					cancel.throwIfAborted();
				}
				if (!s.input) s.rotation = rotation;
			}
			return s.unit;
		} finally {
			this.#pending.delete(pending);
		}
	}
	finishRun(session: string, run: string) {
		for (const job of this.#pending) if (job.session === session && job.run === run) job.controller.abort();
		for (const s of this.#stations.values())
			if (s.agent === session && s.run === run) this.release(session, s.unit.id, run);
	}
	#mine(session: string, id: string, run: string) {
		const s = this.#stations.get(id);
		if (!s || s.agent !== session || s.run !== run) throw new Notice("이 작업에서 기기에 먼저 연결해 주세요.");
		if (s.driver) throw new Notice("사람이 조작 중이에요. 넘겨받기 전에는 다른 도구로도 조작하지 마세요.");
		this.#renew(s, session, run);
		return s;
	}
	agentInput(session: string, id: string, g: Gesture, run = session) {
		return this.#act(this.#mine(session, id, run), g);
	}
	agentCapture(session: string, id: string, run = session) {
		const s = this.#mine(session, id, run);
		if (s.agentShot) throw new Notice("이미 캡처 중이에요. 잠시 뒤 다시 시도해 주세요.");
		const shot = new AbortController();
		s.agentShot = shot;
		return this.#sys
			.screenshot(s.unit, shot.signal)
			.then((bytes) => {
				// Even if a native capture raced cancellation, a frame taken
				// across a human handoff must never reach the agent.
				if (shot.signal.aborted || s.agent !== session || s.run !== run || s.driver || this.#stations.get(id) !== s)
					throw new Notice("조작 권한이 바뀌어 캡처를 취소했어요.");
				return bytes;
			})
			.finally(() => {
				if (s.agentShot === shot) s.agentShot = undefined;
			});
	}
	release(session: string, id: string, run = session, expired = false) {
		const s = this.#stations.get(id);
		if (!s || s.agent !== session || s.run !== run) return;
		clearTimeout(s.lease);
		s.agentShot?.abort();
		s.agent = undefined;
		s.run = undefined;
		if (!s.driver) {
			s.input?.close();
			s.input = undefined;
		}
		this.#idle(s, expired);
		this.#status(s);
		this.#announce();
	}
	async close() {
		if (this.closed) return;
		this.#gone.abort();
		clearTimeout(this.#pressureTimer);
		clearInterval(this.#pulse);
		this.#peers.clear();
		await Promise.allSettled(
			[...this.#stations.values()].map(async (s) => {
				// Keep the cross-host lock until the matching process is actually stopped.
				const unlock = s.unlock;
				s.unlock = undefined;
				try {
					this.#retire(s);
					if (s.owned) await (s.stop ?? this.#stopOwned(s, s.owned));
				} finally {
					unlock?.();
				}
			}),
		);
	}
}
