import type { Context } from "@earendil-works/pi-roam/v1";
import type { Action } from "@earendil-works/pi-roam/v1/web";
import { attach } from "./attach.tsx";
import { type Dimensions, Display, download, packet, upright } from "./display.ts";
import {
	APK_CHUNK,
	APK_PICKER,
	type ClientMessage,
	type Device,
	FOLLOW,
	type Gesture,
	type Mode,
	REVIEW_MS,
	SCREENSHOT,
	type ServerMessage,
} from "./plugins/agent-simulator/core/wire.ts";

const picker: Device = {
	id: APK_PICKER,
	platform: "android",
	name: "APK 미리보기",
	runtime: "초경량 · 직접 빌드한 APK",
	mode: "preview",
	state: "off",
	owned: false,
	agent: "none",
	viewers: 0,
};

type Status = Extract<ServerMessage, { kind: "status" }>;
export type View = {
	rows: Device[];
	missing: string[];
	id: string;
	controller: Status["driver"];
	slow: boolean;
	stage: "opening" | "ready" | "starting" | "connecting" | "live" | "paused" | "stopping" | "failed";
	error: string;
	toast: string;
	busy: boolean;
	size?: Dimensions;
	upload?: number;
	review?: boolean;
	parked?: boolean;
};
export const initial: View = {
	rows: [],
	missing: [],
	id: "",
	stage: "opening",
	controller: "free",
	slow: false,
	error: "",
	toast: "",
	busy: false,
};
type Call = (ctx: Context) => Promise<{ url: string }>;
export class Link {
	#display: Display;
	#active = false;
	#ended = false;
	#visible = true;
	#cycle = 0;
	#socket?: WebSocket;
	#retry?: number;
	#backoff = 500;
	#wanted: string;
	#watched = "";
	#ready = false;
	#stamp = 0;
	#ticket: Call;
	#run: Action["overlap"];
	#paint: (view: View) => void;
	#route: (id: string) => void;
	#draft: string;
	#timers = new Set<number>();
	#shot?: "attach" | "save";
	#shotTimeout?: number;
	#toastTimeout?: number;
	#timer?: number;
	#last = 0;
	#transfer?: { file: File; offset: number };
	#paused = false;
	#follow = false;
	#review?: number;
	#state: View = initial;
	constructor(
		canvas: HTMLCanvasElement,
		ticket: Call,
		run: Action["overlap"],
		paint: (v: View) => void,
		wanted: string | undefined,
		route: (id: string) => void,
		draft: string,
	) {
		this.#display = new Display(canvas, (size) => {
			this.#set({ stage: "live", size, error: "" });
		});
		this.#paint = paint;
		this.#ticket = ticket;
		this.#run = run;
		this.#follow = !!wanted?.startsWith(FOLLOW);
		this.#wanted = this.#follow ? wanted!.slice(FOLLOW.length) : (wanted ?? "");
		this.#route = route;
		this.#draft = draft;
	}
	get state() {
		return this.#state;
	}
	#set(patch: Partial<View>) {
		if (this.#ended) return;
		this.#state = { ...this.#state, ...patch };
		this.#paint(this.#state);
	}
	#later(doIt: () => void, ms: number) {
		const id = window.setTimeout(() => {
			this.#timers.delete(id);
			if (!this.#ended) doIt();
		}, ms);
		this.#timers.add(id);
		return id;
	}
	#clearTimer(id?: number) {
		if (id !== undefined) {
			window.clearTimeout(id);
			this.#timers.delete(id);
		}
	}
	toast(message: string, ms = 2500) {
		this.#clearTimer(this.#toastTimeout);
		this.#set({ toast: message });
		this.#toastTimeout = this.#later(() => this.#set({ toast: "" }), ms);
	}
	#send(message: ClientMessage) {
		if (this.#socket?.readyState !== WebSocket.OPEN) return;
		this.#socket.send(JSON.stringify(message));
	}
	#resetFrame() {
		this.#clearTimer(this.#review);
		this.#review = undefined;
		this.#stamp++;
		this.#watched = "";
		this.#shot = undefined;
		this.#clearTimer(this.#shotTimeout);
		this.#display.clear();
		this.#transfer = undefined;
		this.#set({
			size: undefined,
			controller: "free",
			slow: false,
			busy: false,
			upload: undefined,
			review: false,
			parked: false,
		});
	}
	#disconnect() {
		this.#cycle++;
		this.#ready = false;
		this.#clearTimer(this.#retry);
		window.clearInterval(this.#timer);
		const s = this.#socket;
		this.#socket = undefined;
		if (s) {
			s.onmessage = s.onclose = s.onerror = s.onopen = null;
			s.close();
		}
		this.#resetFrame();
	}
	end() {
		this.#ended = true;
		this.#active = false;
		this.#disconnect();
		for (const id of this.#timers) window.clearTimeout(id);
		this.#timers.clear();
	}
	visible(yes: boolean) {
		this.#visible = yes;
		if (yes && !this.#active && !this.#ended) {
			this.#active = true;
			this.#connect();
		} else if (!yes && this.#active) {
			this.#active = false;
			this.#disconnect();
			this.#set({ stage: "opening" });
		}
	}
	#connect() {
		if (!this.#visible || this.#ended) return;
		this.#disconnect();
		const cycle = this.#cycle;
		this.#set({ stage: "opening", error: "" });
		void this.#run(this.#ticket)
			.then((reply) => {
				if (this.#cycle !== cycle || !this.#active) return;
				if (reply.kind !== "done") {
					this.#retryLater();
					return;
				}
				const url = new URL(reply.value.url, location.href);
				url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
				const socket = new WebSocket(url);
				this.#socket = socket;
				socket.binaryType = "arraybuffer";
				this.#last = Date.now();
				this.#timer = window.setInterval(() => {
					if (Date.now() - this.#last > 32000) this.#connect();
				}, 8000);
				socket.onopen = () => {
					this.#send({ kind: "list" });
				};
				socket.onmessage = ({ data }) => {
					this.#last = Date.now();
					if (typeof data === "string") this.#receive(JSON.parse(data));
					else if (data instanceof ArrayBuffer) void this.#image(data);
				};
				socket.onclose = (event) => {
					if (cycle !== this.#cycle) return;
					this.#disconnect();
					if (event.code === 4403) {
						this.#set({ stage: "failed", error: "이 화면은 소유자만 볼 수 있어요." });
						return;
					}
					this.#retryLater();
				};
			})
			.catch(() => {
				if (cycle === this.#cycle) this.#retryLater();
			});
	}
	#retryLater() {
		this.#set({ stage: "failed", error: "연결이 끊어졌어요. 다시 연결하는 중이에요." });
		this.#retry = this.#later(() => this.#connect(), this.#backoff);
		this.#backoff = Math.min(this.#backoff * 2, 9000);
	}
	#receive(m: ServerMessage) {
		switch (m.kind) {
			case "upload":
				void this.#next(m.offset);
				break;
			case "ping":
				this.#send({ kind: "pong" });
				break;
			case "error":
				if (m.fatal) {
					this.#resetFrame();
					this.#set({ stage: "failed", error: m.message });
				} else {
					if (this.#state.stage === "stopping") this.#set({ stage: this.#state.size ? "live" : "ready" });
					this.#shot = undefined;
					this.#clearTimer(this.#shotTimeout);
					this.#set({ busy: false });
					this.toast(m.message, 4200);
				}
				break;
			case "ready":
				if (!m.id) {
					this.#resetFrame();
					this.#set({ stage: "ready" });
					break;
				}
				this.#follow = false;
				this.#wanted = m.id;
				this.#route(m.id);
				this.#transfer = undefined;
				this.#set({ id: m.id, stage: "connecting", upload: undefined });
				break;
			case "status":
				if (this.#state.id !== m.id) return;
				this.#watched = m.id;
				this.#set({ controller: m.driver, slow: m.slow });
				break;
			case "list": {
				const { devices, preferred, missing } = m;
				const rows = devices.some((d) => d.mode === "preview") ? devices : [...devices, picker];
				const fresh = !this.#ready;
				this.#ready = true;
				this.#backoff = 500;
				const desired =
					rows.find((x) => x.id === this.#wanted) ??
					(this.#wanted.startsWith("apk:") ? rows.find((d) => d.mode === "preview") : undefined) ??
					(this.#follow
						? (rows.find((x) => x.state === "off" && x.mode === "standard") ??
							rows.find((x) => x.id === APK_PICKER))
						: undefined) ??
					rows.find((x) => x.id === preferred) ??
					rows.find((x) => x.state === "on" && x.agent !== "other") ??
					rows.find((x) => x.state === "off" && x.mode === "standard") ??
					rows[0];
				const existing = rows.find((x) => x.id === this.#state.id);
				const prior = this.#state.rows.find((x) => x.id === this.#state.id);
				this.#set({ rows, missing });
				if (this.#state.stage === "starting" && !fresh) break;
				if (!fresh && existing?.state === "on" && this.#follow && this.#wanted === existing.id) {
					if (existing.agent === "mine") {
						this.#stopReview();
						if (this.#state.parked || this.#state.stage === "ready") this.select(existing.id, false);
					} else if (existing.agent === "other") {
						if (!this.#paused) this.select(existing.id, false);
					} else if (
						!this.#paused &&
						this.#state.controller !== "me" &&
						(this.#state.stage === "live" || this.#state.stage === "connecting")
					) {
						this.#startReview();
					}
					break;
				}
				if (fresh || !existing) {
					if (desired) {
						if (desired.agent === "other" && this.#wanted !== desired.id) this.#paused = true;
						const error = this.#state.stage === "failed" && prior?.mode === "preview" ? this.#state.error : "";
						this.select(desired.id, false);
						if (error && desired.id === APK_PICKER) this.#set({ stage: "failed", error });
					} else this.#set({ stage: "ready", id: "" });
				} else if (existing.state === "on" && prior?.state !== "on" && !this.#paused && !this.#watched)
					this.select(existing.id, false);
				else if (existing.state === "off" && this.#state.stage !== "failed" && this.#state.stage !== "ready") {
					this.#resetFrame();
					this.#set({ stage: "ready" });
				}
				break;
			}
		}
	}
	async #image(data: ArrayBuffer) {
		const entry = packet(data);
		if (!entry) return;
		const { tag, turn, seq, blob } = entry;
		const stamp = this.#stamp;
		if (tag === SCREENSHOT) {
			const purpose = this.#shot;
			if (!purpose) return;
			this.#shot = undefined;
			this.#clearTimer(this.#shotTimeout);
			try {
				const png = await upright(blob, turn);
				if (stamp !== this.#stamp) return;
				const preview = this.#state.id.startsWith("apk:");
				const file = new File(
					[png],
					`${preview ? "APK-Preview" : "Simulator"}-${new Date().toISOString().replace(/[T:.]/g, "-").slice(0, 19)}.png`,
					{ type: "image/png" },
				);
				if (purpose === "attach")
					this.toast(
						attach(this.#draft, file)
							? "대화 입력창에 첨부했어요."
							: "첨부할 입력창이 없어요. 원본을 저장해 주세요.",
					);
				else {
					download(file);
					this.toast(preview ? "미리보기 PNG를 내보냈어요." : "원본 PNG를 내보냈어요.");
				}
			} catch {
				this.toast("이미지를 내보내지 못했어요.");
			} finally {
				if (stamp === this.#stamp) this.#set({ busy: false });
			}
			return;
		}
		if (!this.#watched || this.#watched !== this.#state.id) {
			this.#send({ kind: "ack", seq });
			return;
		}
		try {
			await this.#display.paint(blob, turn);
		} catch {
			if (stamp === this.#stamp) {
				this.#send({ kind: "leave" });
				this.#resetFrame();
				this.#set({ stage: "failed", error: "화면을 그리지 못했어요. 다시 연결해 주세요." });
			}
		} finally {
			if (stamp === this.#stamp) this.#send({ kind: "ack", seq });
		}
	}
	// An automatic part shows a last look, then actually leaves the shared
	// feed. A manually opened view, "계속 보기", or direct control opts out.
	#stopReview() {
		this.#clearTimer(this.#review);
		this.#review = undefined;
		if (this.#state.review) this.#set({ review: false });
	}
	#startReview() {
		if (this.#review !== undefined) return;
		this.#set({ review: true });
		this.#review = this.#later(() => {
			this.#review = undefined;
			if (this.#follow && this.#state.controller !== "me") this.select(this.#wanted, false);
		}, REVIEW_MS);
	}
	keep() {
		if (!this.#follow) return;
		this.#follow = false;
		this.#stopReview();
		this.#route(this.#wanted);
	}
	address(value: string | undefined) {
		if (!value) return;
		const follow = value.startsWith(FOLLOW);
		const id = follow ? value.slice(FOLLOW.length) : value;
		if (this.#wanted === id) {
			// A tool must not convert a human's existing viewer to automatic.
			if (!follow && this.#follow) {
				this.#follow = false;
				this.#stopReview();
				if (this.#state.parked) {
					this.#paused = false;
					this.select(id, false);
				}
			}
			return;
		}
		this.#follow = follow;
		this.#paused = false;
		this.#wanted = id;
		if (!this.#ready) return;
		if (this.#state.rows.some((x) => x.id === id)) this.select(id, false);
		else {
			this.#ready = false;
			this.#send({ kind: "list" });
		}
	}
	select(id: string, route = true) {
		const unit = this.#state.rows.find((u) => u.id === id);
		if (!unit) return;
		const quiet = this.#follow && !route;
		if (this.#wanted !== id && route) this.#paused = false;
		if (route || id !== this.#wanted) this.#follow = false;
		if (this.#follow) this.#paused = unit.state === "on" && unit.agent !== "mine";
		this.#wanted = id;
		if (route) this.#route(id);
		this.#resetFrame();
		const live = unit.state === "on" && !this.#paused;
		this.#set({
			id,
			error: "",
			stage: live ? "connecting" : this.#paused && unit.state === "on" ? "paused" : "ready",
			parked: this.#follow && this.#paused,
		});
		this.#send(live ? { kind: "watch", id } : { kind: "leave", quiet });
	}
	refresh() {
		if (!this.#ready) {
			this.#connect();
			return;
		}
		if (this.#state.stage === "failed") {
			this.#paused = false;
			this.select(this.#state.id);
		}
		this.#send({ kind: "list" });
	}
	pause() {
		this.keep();
		this.#paused = !this.#paused;
		this.select(this.#state.id, false);
	}
	preview(file: File, webView: boolean) {
		if (!this.#ready || this.#state.id !== APK_PICKER || this.#transfer) return;
		this.#paused = false;
		this.#transfer = { file, offset: 0 };
		this.#set({ stage: "starting", error: "", upload: 0 });
		this.#send({ kind: "apk", name: file.name, size: file.size, ownBuild: true, webView });
	}
	async #next(offset: number) {
		const t = this.#transfer;
		if (!t || offset !== t.offset) return;
		const size = t.file.size;
		const progress = offset === size ? 100 : Math.floor((100 * offset) / size);
		if (progress !== this.#state.upload) this.#set({ upload: progress });
		if (offset === size) return;
		t.offset = Math.min(size, offset + APK_CHUNK);
		try {
			const bytes = await t.file.slice(offset, t.offset).arrayBuffer();
			if (t !== this.#transfer) return;
			if (bytes.byteLength !== t.offset - offset || this.#socket?.readyState !== WebSocket.OPEN) throw new Error();
			this.#socket.send(bytes);
		} catch {
			if (t !== this.#transfer) return;
			this.cancelPreview();
			this.#set({ stage: "failed", error: "APK를 읽지 못했어요. 파일을 다시 선택해 주세요." });
		}
	}
	cancelPreview() {
		if (!this.#transfer) return;
		this.#send({ kind: "leave" });
		this.#transfer = undefined;
		this.#set({ stage: "ready", upload: undefined, error: "" });
	}
	start(mode: Mode) {
		if (!this.#ready || this.#state.stage === "starting") return;
		this.#paused = false;
		this.#set({ stage: "starting", error: "" });
		this.#send({ kind: "start", mode, id: this.#state.id });
	}
	stop() {
		this.#stopReview();
		this.#set({ stage: "stopping" });
		this.#send({ kind: "stop", id: this.#state.id });
	}
	control(on: boolean) {
		if (on) this.keep();
		this.#send({ kind: "control", on });
	}
	input(gesture: Gesture) {
		if (this.#state.stage !== "live") return;
		if (this.#state.controller === "free") this.control(true);
		if (this.#state.controller === "agent" || this.#state.controller === "other") return;
		this.#send({ kind: "input", gesture });
	}
	capture(purpose: "attach" | "save") {
		if (this.#state.busy || this.#state.stage !== "live") return;
		this.#shot = purpose;
		this.#set({ busy: true });
		this.#send({ kind: "capture" });
		this.#shotTimeout = this.#later(() => {
			this.#shot = undefined;
			this.#set({ busy: false });
			this.toast("캡처 응답이 늦어요. 다시 시도해 주세요.");
		}, 13000);
	}
}
