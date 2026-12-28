import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { ApkPicker } from "./apk-picker.tsx";
import { Access } from "./contract.ts";
import { Icon, PlatformIcon, type SymbolName } from "./icons.tsx";
import { initial, Link, type View } from "./link.ts";
import {
	APK_PICKER,
	type Device,
	type Mode,
	type Platform,
	supportsLightPhone,
	warmMs,
} from "./plugins/agent-simulator/core/wire.ts";
import styles from "./sim.module.css";
import { Touch } from "./touch.tsx";

const empty = [] as const;
type Menu = "devices" | "actions" | "stop" | "keyboard";
const gb = (bytes?: number) =>
	bytes ? (bytes < 1073741824 ? `${Math.round(bytes / 1048576)} MiB` : `${(bytes / 1073741824).toFixed(1)} GiB`) : "";
const title = (d: Device) => d.name.replace(/^Roam · /, "");
const idleText = (d: Device) => {
	const ms = warmMs(d);
	const duration = ms === 90_000 ? "1분 30초" : ms === 30_000 ? "30초" : `${ms / 60_000}분`;
	return `사용이 끝나면 최대 ${duration} 동안 바로 이어볼 수 있어요. 메모리가 부족하면 더 일찍 종료해요.`;
};
function Tool({
	icon,
	label,
	doIt,
	disabled = false,
	pressed,
	children,
}: {
	icon: SymbolName;
	label: string;
	doIt: () => void;
	disabled?: boolean;
	pressed?: boolean;
	children?: ReactNode;
}) {
	return (
		<button
			type="button"
			className={styles.tool}
			onClick={doIt}
			aria-label={label}
			data-hint={label}
			disabled={disabled}
			aria-pressed={pressed}
		>
			<Icon name={icon} />
			{children}
		</button>
	);
}

function Stub({ ios }: { ios: boolean }) {
	return (
		<div className={styles.art} data-platform={ios ? "ios" : "android"} aria-hidden="true">
			<div className={styles.frost} />
			<div className={styles.glass}>
				<i />
				<i />
				<i />
				<em />
				<b />
			</div>
		</div>
	);
}
function Empty({
	device,
	link,
	view,
	choose,
	platform,
}: {
	device?: Device;
	link?: Link;
	view: View;
	choose: () => void;
	platform: Platform;
}) {
	const preview = view.rows.find((d) => d.mode === "preview");
	const ios = platform === "ios";
	const canSlim = !ios || (!!device && supportsLightPhone(device.runtime) && !view.missing.includes("SimSlim"));
	const [mode, setMode] = useState<Mode>(
		device?.mode === "light" || (ios && device?.state === "off" && canSlim) ? "light" : "standard",
	);
	const unavailable = mode === "light" && device?.mode !== "light" && !canSlim;
	const bootLabel = ios && mode === "light" ? "경량 iPhone 켜기" : "기기 켜기";
	const waiting = view.stage === "starting" || device?.state === "starting";
	const paused = view.stage === "paused";
	const failed = view.stage === "failed";
	const turning =
		waiting ||
		view.stage === "connecting" ||
		view.stage === "opening" ||
		view.stage === "stopping" ||
		device?.state === "stopping";
	const ready = !paused && !turning && !failed && device !== undefined;
	const main = failed
		? "연결할 수 없어요"
		: waiting
			? "기기를 켜는 중…"
			: view.stage === "opening"
				? "기기를 찾는 중…"
				: view.stage === "connecting"
					? "화면을 불러오는 중…"
					: turning
						? "기기를 끄는 중…"
						: paused
							? view.parked
								? "작업이 끝나 전송을 멈췄어요"
								: "화면 전송 일시 정지"
							: device
								? title(device)
								: ios
									? "등록된 iPhone이 없어요"
									: "등록된 Android 기기가 없어요";
	const desc = failed
		? view.error
		: paused && device?.agent === "other"
			? "다른 세션이 사용하고 있어요. 화면만 먼저 볼 수 있어요."
			: waiting
				? "다른 일을 해도 괜찮아요. 준비되면 여기에 표시할게요."
				: turning
					? device?.name
					: paused
						? device?.owned
							? idleText(device)
							: "기기는 계속 실행 중이에요."
						: device
							? device.runtime + (device.mode === "light" ? " · 경량" : "")
							: ios
								? "Xcode에서 시뮬레이터를 추가해 주세요."
								: "Android Studio에서 가상 기기를 추가해 주세요.";
	return (
		<div className={styles.empty} data-sim-empty="">
			<div className={styles.idle}>
				<Stub ios={ios} />
				<strong>{main}</strong>
				<span className={styles.note}>{desc}</span>
				{ready && device.mode !== "light" && (
					<fieldset className={styles.modes} aria-label="실행 모드">
						<button type="button" aria-pressed={mode === "standard"} onClick={() => setMode("standard")}>
							표준
						</button>
						<button
							type="button"
							aria-pressed={mode === "light"}
							disabled={!canSlim}
							onClick={() => setMode("light")}
						>
							<Icon name="bolt" size={13} />
							경량
						</button>
						{!ios && preview && (
							<button type="button" aria-pressed={false} onClick={() => link?.select(preview.id)}>
								<Icon name="apk" size={14} />
								초경량
							</button>
						)}
					</fieldset>
				)}
				{ready && (
					<div className={styles.note}>
						{unavailable ? (
							"경량 iPhone을 준비할 수 없어요. 표준을 선택해 주세요."
						) : mode === "standard" ? (
							"기존 환경 그대로 검증해요."
						) : ios ? (
							<>
								별도 iPhone에서 화면과 터치를 확인해요.
								<br />
								기존 앱과 알림은 표준 모드를 쓰세요.
							</>
						) : (
							"1280MiB · CPU 2개 · 30Hz · 카메라 꺼짐. 종료하면 변경 사항은 사라져요."
						)}
					</div>
				)}
				{turning ? (
					<span className={styles.loading} />
				) : (
					<button
						type="button"
						className={styles.primary}
						disabled={!link || (ready && unavailable)}
						onClick={() => {
							if (!link) return;
							if (paused) link.pause();
							else if (failed || !device) link.refresh();
							else link.start(mode);
						}}
					>
						<Icon name={paused ? "play" : ready ? "power" : "refresh"} size={16} />
						{paused
							? device?.agent === "other"
								? "화면 보기"
								: "다시 보기"
							: ready
								? bootLabel
								: failed
									? "다시 연결"
									: "새로고침"}
					</button>
				)}
				{!turning && !ready && !paused && view.rows.length > 0 && (
					<button className={styles.textButton} type="button" onClick={choose}>
						다른 기기 선택
					</button>
				)}
			</div>
		</div>
	);
}

export function SimulatorPane({ session, conversation, route }: SidePartProps<string | undefined>) {
	const hold = useHeld(Access, { session }, empty);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const api = held?.plain;
	const shown = usePaneShown();
	const [link, setLink] = useState<Link>();
	const [view, setView] = useState<View>(initial);
	const [platform, setPlatform] = useState<Platform>("ios");
	const [menu, setMenu] = useState<Menu>();
	const [bare, setBare] = useState(false);
	const [text, setText] = useState("");
	const canvas = useRef<HTMLCanvasElement>(null);
	const pane = useRef<HTMLDivElement>(null);
	const latest = useRef(route);
	latest.current = route;
	const selected = view.rows.find((x) => x.id === view.id);
	const os = selected?.platform ?? platform;
	const ios = os === "ios";
	const live = view.stage === "live";
	const preview = selected?.mode === "preview";
	const apkRow = view.rows.find((d) => d.mode === "preview");
	const lastAvd = useRef<string | undefined>(undefined);
	if (selected?.platform === "android" && !preview) lastAvd.current = selected.id;
	const avd =
		view.rows.find((d) => d.id === lastAvd.current) ??
		view.rows.find((d) => d.platform === "android" && d.mode !== "preview");
	const busy = view.stage === "starting" || view.stage === "stopping";
	const me = view.controller === "me";
	const blocked = view.controller === "other" || view.controller === "agent";
	const toggle = (next: Menu) => setMenu((m) => (m === next ? undefined : next));
	const dialogDevice = useRef(view.id);
	useEffect(() => {
		if (dialogDevice.current === view.id) return;
		dialogDevice.current = view.id;
		setMenu(undefined);
		setText("");
	}, [view.id]);
	useEffect(() => {
		if (!api || !shown || !canvas.current || !pane.current) return;
		const c = new Link(
			canvas.current,
			(ctx) => api.attach({}, ctx),
			overlap,
			setView,
			latest.current.value,
			(id) => latest.current.replace(id),
			`${session}/${conversation}`,
		);
		setLink(c);
		let intersecting = true;
		const visible = () => c.visible(!document.hidden && intersecting);
		const hidden = () => c.visible(false);
		const observer = new IntersectionObserver((entries) => {
			const last = entries.at(-1);
			if (last) {
				intersecting = last.isIntersecting;
				visible();
			}
		});
		observer.observe(pane.current);
		visible();
		document.addEventListener("visibilitychange", visible);
		window.addEventListener("pagehide", hidden);
		window.addEventListener("pageshow", visible);
		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", visible);
			window.removeEventListener("pagehide", hidden);
			window.removeEventListener("pageshow", visible);
			c.end();
		};
	}, [api, session, conversation, overlap, shown]);
	useEffect(() => {
		link?.address(route.value);
	}, [link, route.value]);
	useEffect(() => {
		if (!menu) return;
		const hide = (e: PointerEvent) => {
			const el = e.target;
			if (el instanceof Element && pane.current?.contains(el) && el.closest("[data-sim-popup],[data-toggle]"))
				return;
			setMenu(undefined);
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setMenu(undefined);
			}
		};
		document.addEventListener("pointerdown", hide, true);
		document.addEventListener("keydown", key, true);
		return () => {
			document.removeEventListener("pointerdown", hide, true);
			document.removeEventListener("keydown", key, true);
		};
	}, [menu]);
	const pick = (unit: Device) => {
		setMenu(undefined);
		setText("");
		setPlatform(unit.platform);
		if (unit.id !== view.id || view.stage === "failed") link?.select(unit.id);
	};
	const change = (tab: Platform) => {
		const rows = view.rows.filter((d) => d.platform === tab);
		const first =
			rows.find((d) => d.agent === "mine") ??
			rows.find((d) => d.state === "on") ??
			rows.find((d) => d.mode === "standard") ??
			rows[0];
		if (first && tab !== os) pick(first);
		else if (tab === os) toggle("devices");
		else link?.toast(tab === "ios" ? "Xcode에 등록된 iPhone이 없어요." : "등록된 Android 가상 기기가 없어요.");
	};
	const doKey = (key: "home" | "apps" | "back" | "rotate" | "wake") => {
		setMenu(undefined);
		link?.input({ kind: "button", key });
	};
	const unavailable = hold.kind === "unavailable" || hold.kind === "failed";
	const ratio = view.size ? view.size.width / view.size.height : 0.46;
	const status =
		me && selected?.agent !== "none"
			? "직접 조작 · 에이전트 대기"
			: me
				? "직접 조작 중"
				: view.controller === "agent"
					? "에이전트 조작 중"
					: view.controller === "other"
						? "다른 창에서 조작 중"
						: view.slow
							? "저속 연결"
							: "실시간";
	const canStop = selected?.owned && selected.state === "on" && !busy;
	const locked = busy || view.stage === "opening" || !link;
	const openKeys = () => {
		toggle("keyboard");
		setText("");
	};
	useEffect(() => {
		if (menu !== "keyboard") return;
		const raf = requestAnimationFrame(() =>
			pane.current?.querySelector<HTMLInputElement>("[data-sim-popup] input")?.focus({ preventScroll: true }),
		);
		return () => cancelAnimationFrame(raf);
	}, [menu]);
	const displayName = selected ? title(selected) : "기기 선택";
	return (
		<div
			ref={pane}
			className={styles.pane}
			data-sim=""
			data-os={os}
			data-stage={view.stage}
			data-apk-live={(preview && live) || undefined}
		>
			{unavailable ? (
				<div className={styles.empty}>이 맥의 Pi 소유자만 기기를 볼 수 있어요.</div>
			) : (
				<>
					<div className={styles.top}>
						<fieldset className={styles.platforms} aria-label="플랫폼">
							{(["ios", "android"] as const).map((tab) => (
								<button
									type="button"
									key={tab}
									aria-label={tab === "ios" ? "iOS" : "Android"}
									aria-pressed={tab === os}
									disabled={locked}
									onClick={() => change(tab)}
								>
									<PlatformIcon ios={tab === "ios"} />
									<span>{tab === "ios" ? "iOS" : "Android"}</span>
								</button>
							))}
						</fieldset>
						<button
							type="button"
							className={styles.device}
							data-toggle=""
							aria-expanded={menu === "devices"}
							disabled={locked}
							title={displayName}
							onClick={() => toggle("devices")}
						>
							<span>{displayName}</span>
							<Icon name="down" size={15} />
						</button>
						{!ios && !preview && apkRow && (live || view.stage === "paused" || view.stage === "failed") && (
							<button
								type="button"
								className={styles.apkQuick}
								aria-label="초경량 APK 미리보기"
								title="초경량 APK 미리보기"
								disabled={locked}
								onClick={() => pick(apkRow)}
							>
								<Icon name="apk" size={15} />
								<span>APK</span>
							</button>
						)}
						<button
							type="button"
							className={styles.more}
							data-toggle=""
							disabled={locked}
							aria-label="기기 옵션"
							aria-expanded={menu === "actions"}
							onClick={() => toggle("actions")}
						>
							<Icon name="more" size={19} />
						</button>
					</div>
					<div className={styles.stage}>
						<div className={styles.fit} hidden={!live}>
							<div
								className={styles.case}
								data-bare={bare}
								data-land={ratio > 1}
								style={{ "--aspect": ratio } as CSSProperties}
							>
								<div className={styles.screen}>
									<canvas ref={canvas} data-preview="" aria-label="실시간 기기 화면" />
									{live && link && <Touch key={view.id} link={link} driver={view.controller} />}
								</div>
								{!bare && ratio <= 1 && (
									<>
										<i />
										<i />
										<i />
									</>
								)}
							</div>
						</div>
						{!live && selected?.id === APK_PICKER && (
							<ApkPicker link={link} view={view} back={avd ? () => pick(avd) : undefined} />
						)}
						{!live && selected?.id !== APK_PICKER && (
							<Empty
								key={view.id}
								device={selected}
								link={link}
								view={view}
								platform={os}
								choose={() => setMenu("devices")}
							/>
						)}
					</div>
					{live && (
						<div className={styles.bottom}>
							{preview && (
								<div className={styles.previewMark}>
									<Icon name="bolt" size={13} />
									초경량 · APK 미리보기<span>기기 검증 아님</span>
								</div>
							)}
							{view.review ? (
								<div className={styles.review} data-review="">
									<span>작업 종료 · 잠시 뒤 화면 정지</span>
									<button type="button" onClick={() => link?.keep()}>
										계속 보기
									</button>
								</div>
							) : (
								<div className={styles.status} data-active={me}>
									<span>
										<i />
										{status}
									</span>
									<span>
										{preview ? (selected?.webView ? "WebKit" : "WebView 꺼짐") : selected?.runtime}
										{selected?.mode === "light" ? " · 경량" : ""}
									</span>
									{selected?.memory ? (
										<span
											title={
												preview
													? "앱 실행 프로세스와 연결된 WebKit의 메모리 추정치"
													: "압축된 메모리를 포함한 기기 프로세스 사용량"
											}
										>
											{gb(selected.memory)}
										</span>
									) : null}
								</div>
							)}
							<div className={styles.bar}>
								<div className={styles.controls}>
									{!ios && <Tool icon="back" label="뒤로" disabled={blocked} doIt={() => doKey("back")} />}
									{!preview && <Tool icon="home" label="홈" disabled={blocked} doIt={() => doKey("home")} />}
									<Tool icon="rotate" label="화면 회전" disabled={blocked} doIt={() => doKey("rotate")} />
									<span data-keybutton="">
										<Tool icon="keyboard" label="텍스트 입력" disabled={blocked} doIt={openKeys} />
									</span>
									<i />
									<Tool
										icon="camera"
										label={preview ? "미리보기 PNG 저장" : "원본 PNG 저장"}
										disabled={view.busy}
										doIt={() => link?.capture("save")}
									/>
									<Tool
										icon="attach"
										label="대화에 첨부"
										disabled={view.busy}
										doIt={() => link?.capture("attach")}
									/>
								</div>
								<button
									type="button"
									data-control=""
									className={styles.control}
									aria-pressed={me}
									disabled={view.controller === "other"}
									onClick={() => {
										link?.control(!me);
										if (!me)
											pane.current
												?.querySelector<HTMLElement>("[data-screen-touch]")
												?.focus({ preventScroll: true });
									}}
								>
									<Icon name={me ? "watch" : "pointer"} size={16} />
									<span>{me ? "조작 종료" : "직접 조작"}</span>
								</button>
							</div>
						</div>
					)}
					{menu === "devices" && (
						<div className={styles.popup} data-sim-popup="devices">
							<div className={styles.caption}>
								기기 선택
								<button
									type="button"
									onClick={() => {
										link?.refresh();
										link?.toast("기기 목록을 새로고침했어요.");
									}}
									aria-label="기기 목록 새로고침"
								>
									<Icon name="refresh" size={16} />
								</button>
							</div>
							{(["ios", "android"] as const).map((group) => {
								const devices = view.rows.filter((d) => d.platform === group);
								return devices.length ? (
									<div key={group}>
										<div className={styles.group}>{group === "ios" ? "iOS" : "Android"}</div>
										{devices.map((d) => (
											<button
												type="button"
												key={d.id}
												className={styles.row}
												data-state={d.state}
												aria-pressed={d.id === view.id}
												onClick={() => pick(d)}
											>
												<span className={styles.phone}>
													{d.mode === "preview" ? (
														<Icon name="apk" size={17} />
													) : (
														<PlatformIcon ios={group === "ios"} />
													)}
												</span>
												<span className={styles.label}>
													<strong>{title(d)}</strong>
													<small>
														{d.runtime}
														{d.mode === "light" ? " · 경량" : ""}
														{d.agent !== "none"
															? " · 에이전트 사용 중"
															: d.state === "on"
																? d.idleUntil
																	? " · 재연결 대기"
																	: " · 실행 중"
																: d.state === "off"
																	? ""
																	: " · 준비 중"}
													</small>
												</span>
												<span className={styles.memory}>{gb(d.memory)}</span>
												{d.id === view.id && <Icon name="check" size={15} />}
											</button>
										))}
									</div>
								) : null;
							})}
							{view.missing.length > 0 && (
								<div className={styles.warn}>확인 필요 · {view.missing.join(", ")}</div>
							)}
						</div>
					)}
					{menu === "actions" && (
						<div className={styles.popup} data-sim-popup="actions">
							{selected && (
								<div className={styles.meta}>
									<strong>{displayName}</strong>
									<span>
										{preview
											? "초경량 · APK 미리보기"
											: selected.runtime + (selected.mode === "light" ? " · 경량" : " · 표준")}
										{selected.memory ? ` · ${gb(selected.memory)}` : ""}
									</span>
									{preview && (
										<span>
											맥에서 실행 · API 37 · {selected.webView ? "WebKit" : "WebView 꺼짐"}
											<br />
											외부 네트워크와 Google Play 서비스 사용 불가
										</span>
									)}
									{live && view.size && (
										<span>
											미리보기 {view.size.width} × {view.size.height} ·{" "}
											{view.slow ? "저속" : `${selected.viewers}개 창`}
										</span>
									)}
								</div>
							)}
							<button
								type="button"
								className={styles.option}
								onClick={() => {
									link?.refresh();
									setMenu(undefined);
								}}
							>
								<Icon name="refresh" />
								기기 목록 새로고침
							</button>
							{(live || view.stage === "paused") && (
								<button
									type="button"
									className={styles.option}
									onClick={() => {
										link?.pause();
										setMenu(undefined);
									}}
								>
									<Icon name={live ? "pause" : "play"} />
									{live ? "화면 전송 멈추기" : "화면 전송 재개"}
								</button>
							)}
							{live && (
								<>
									<button
										type="button"
										className={styles.option}
										onClick={() => {
											setBare(!bare);
											setMenu(undefined);
										}}
									>
										<Icon name="border" />
										{bare ? "기기 테두리 보기" : "테두리 없이 보기"}
									</button>
									<button type="button" className={styles.option} disabled={blocked} onClick={openKeys}>
										<Icon name="keyboard" />
										텍스트 입력
									</button>
									{!preview && (
										<button
											type="button"
											className={styles.option}
											disabled={blocked}
											onClick={() => doKey("apps")}
										>
											<Icon name="apps" />앱 전환기
										</button>
									)}
									{!ios && !preview && (
										<button
											type="button"
											className={styles.option}
											disabled={blocked}
											onClick={() => doKey("wake")}
										>
											<Icon name="wake" />
											화면 깨우기
										</button>
									)}
								</>
							)}
							{selected?.state === "on" && (
								<div className={styles.footnote}>
									{selected.owned
										? idleText(selected) + (preview ? " 종료하면 임시 앱 데이터를 지워요." : "")
										: "외부에서 켠 기기예요. 이 창을 닫아도 기기는 계속 실행돼요."}
								</div>
							)}
							{canStop && (
								<button type="button" data-stop="" className={styles.option} onClick={() => setMenu("stop")}>
									<Icon name="power" />
									{preview ? "미리보기 종료" : "기기 끄기"}
								</button>
							)}
						</div>
					)}
					{menu === "stop" && (
						<div className={styles.popup} data-sim-popup="stop">
							<div className={styles.meta}>
								<strong>{preview ? "미리보기를 종료할까요?" : `${displayName}을 끌까요?`}</strong>
								<span>
									{preview
										? "임시 복사본과 앱 데이터를 지워요. 원본 APK는 그대로예요."
										: !ios && selected?.mode === "light"
											? "경량 모드라서 이 기기에서 바꾼 내용은 사라져요."
											: "실행 중인 앱도 모두 종료돼요."}
								</span>
							</div>
							<div className={styles.pair}>
								<button type="button" onClick={() => setMenu(undefined)}>
									취소
								</button>
								<button
									type="button"
									data-stop=""
									onClick={() => {
										setMenu(undefined);
										link?.stop();
									}}
								>
									{preview ? "미리보기 종료" : "기기 끄기"}
								</button>
							</div>
						</div>
					)}
					{menu === "keyboard" && (
						<form
							className={styles.popup}
							data-sim-popup="keyboard"
							onSubmit={(e) => {
								e.preventDefault();
								if (!text || blocked) return;
								link?.input({ kind: "text", text });
								setText("");
								setMenu(undefined);
							}}
						>
							<div className={styles.caption}>
								{preview ? "앱에 텍스트 입력" : "기기에 텍스트 입력"}
								<button type="button" aria-label="닫기" onClick={() => setMenu(undefined)}>
									<Icon name="close" size={16} />
								</button>
							</div>
							<input
								aria-label="보낼 텍스트"
								placeholder="입력할 칸을 기기에서 먼저 눌러 주세요"
								maxLength={2048}
								autoComplete="off"
								value={text}
								onChange={(e) => setText(e.currentTarget.value)}
							/>
							<div className={styles.pair}>
								<small>기기 클립보드를 사용할 수 있어요.</small>
								<button type="submit" disabled={!text || blocked}>
									입력
								</button>
							</div>
						</form>
					)}
					{view.toast && <output className={styles.toast}>{view.toast}</output>}
				</>
			)}
		</div>
	);
}
