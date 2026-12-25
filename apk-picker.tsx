import { useRef, useState } from "react";
import { Icon } from "./icons.tsx";
import type { Link, View } from "./link.ts";
import { APK_LIMIT, apkLabel } from "./plugins/agent-simulator/core/wire.ts";
import styles from "./sim.module.css";

// File selection never launches code. Drop and chooser share the same
// review/confirmation step, including when the visitor is on a phone.
export function ApkPicker({ link, view, back }: { link?: Link; view: View; back?: () => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [file, setFile] = useState<File>();
	const [drag, setDrag] = useState(false);
	const [problem, setProblem] = useState("");
	const [trusted, setTrusted] = useState(false);
	const [webView, setWebView] = useState(false);
	const [resetError, setResetError] = useState(false);
	const missing = view.missing.includes("apksim");
	const progress = view.upload;
	const working = progress !== undefined;
	const disabled = working || missing || !link || view.stage === "opening";
	const choose = (files: FileList | null) => {
		if (!files?.length || disabled) return;
		const item = files[0];
		setResetError(true);
		setTrusted(false);
		setWebView(false);
		setFile(undefined);
		if (files.length !== 1 || !apkLabel(item.name) || !item.size) {
			setProblem("단일 .apk 파일 하나만 선택해 주세요.");
			return;
		}
		if (item.size > APK_LIMIT) {
			setProblem("512MiB 이하의 APK를 선택해 주세요.");
			return;
		}
		setProblem("");
		setFile(item);
	};
	const issue =
		problem ||
		(missing ? "이 맥에 APK 미리보기 도구가 없어요." : !resetError && view.stage === "failed" ? view.error : "");
	return (
		<div className={styles.empty} data-apk-picker="">
			<div className={styles.apkForm}>
				<span className={styles.tag}>
					<Icon name="bolt" size={14} />
					초경량
				</span>
				<strong>APK 미리보기</strong>
				<p>
					가상 기기를 켜지 않고 이 맥에서
					<br />앱 화면과 터치를 확인해요.
				</p>
				<input
					ref={input}
					type="file"
					accept=".apk,application/vnd.android.package-archive"
					hidden
					aria-label="APK 파일"
					onChange={(e) => {
						choose(e.currentTarget.files);
						e.currentTarget.value = "";
					}}
				/>
				<button
					type="button"
					className={styles.drop}
					aria-label={file ? "다른 APK 선택" : "APK 파일 선택"}
					data-file={!!file}
					data-drag={drag}
					disabled={disabled}
					onClick={() => input.current?.click()}
					onDragOver={(e) => {
						e.preventDefault();
						e.stopPropagation();
						if (!disabled) {
							e.dataTransfer.dropEffect = "copy";
							setDrag(true);
						}
					}}
					onDragLeave={(e) => {
						if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false);
					}}
					onDrop={(e) => {
						e.preventDefault();
						e.stopPropagation();
						setDrag(false);
						choose(e.dataTransfer.files);
					}}
				>
					<span>
						<Icon name={file ? "apk" : "upload"} size={22} />
					</span>
					<b title={file?.name}>{file?.name ?? "APK 파일 선택"}</b>
					<small>
						{working
							? progress === 100
								? "앱을 여는 중…"
								: `맥에 전송 중 · ${progress}%`
							: file
								? `${file.size < 1048576 ? `${Math.ceil(file.size / 1024)} KiB` : `${(file.size / 1048576).toFixed(1)} MiB`} · 다른 파일 선택`
								: "여기에 놓거나 눌러서 선택 · 최대 512MiB"}
					</small>
					{working && <progress aria-label="APK 전송" max={100} value={progress === 100 ? undefined : progress} />}
				</button>
				{file && !working && (
					<div className={styles.options}>
						<label className={styles.trust}>
							<input
								type="checkbox"
								data-own-build=""
								checked={trusted}
								onChange={(e) => setTrusted(e.currentTarget.checked)}
							/>
							직접 빌드한 신뢰할 수 있는 앱이에요.
						</label>
						<label className={styles.trust}>
							<input
								type="checkbox"
								data-webview=""
								checked={webView}
								onChange={(e) => setWebView(e.currentTarget.checked)}
							/>
							WebView 표시 <span>맥 WebKit</span>
						</label>
						{webView && (
							<div className={styles.caveat}>
								WebKit을 쓰면 격리 범위가 줄어 앱이 맥의 로컬 서비스에 접근할 수 있어요.
							</div>
						)}
					</div>
				)}
				{issue && (
					<div role="alert" className={styles.apkError}>
						{issue}
					</div>
				)}
				{working ? (
					<button
						type="button"
						className={styles.cancel}
						onClick={() => {
							link?.cancelPreview();
							setTrusted(false);
						}}
					>
						취소
					</button>
				) : file ? (
					<button
						className={styles.run}
						type="button"
						disabled={disabled || !trusted}
						onClick={() => {
							if (trusted) {
								setResetError(false);
								link?.preview(file, webView);
							}
						}}
					>
						<Icon name="play" size={15} />
						미리보기 시작
					</button>
				) : null}
				<div className={styles.caveat}>
					외부 네트워크와 Google Play 서비스 없이 실행해요. 실제 Android 검증은 표준 모드를 써 주세요.
				</div>
				{back && !working && (
					<button type="button" className={styles.goBack} onClick={back}>
						<Icon name="back" size={14} />
						Android 기기로 돌아가기
					</button>
				)}
			</div>
		</div>
	);
}
