import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import type { Link, View } from "./link.ts";
import type { Point } from "./plugins/agent-simulator/core/wire.ts";
import styles from "./sim.module.css";

function where(element: HTMLElement, e: { clientX: number; clientY: number }): Point {
	const r = element.getBoundingClientRect();
	return {
		x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
		y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
	};
}
const special = new Set([
	"Backspace",
	"Delete",
	"Tab",
	"Enter",
	"ArrowLeft",
	"ArrowRight",
	"ArrowUp",
	"ArrowDown",
	"Space",
]);

// Translate a mouse/pen/touch into a real contact. No synthesized click on
// pointer-up. Coalesce moves at the display rate and always release a finger.
export function Touch({ link, driver }: { link: Link; driver: View["controller"] }) {
	const button = useRef<HTMLButtonElement>(null);
	const finger = useRef<{ id: number; last: Point; move?: number } | null>(null);
	const busy = driver === "other" || driver === "agent";
	useEffect(() => {
		const el = button.current;
		if (!el || busy) return;
		let wheel: Point | undefined;
		let finish: number | undefined;
		function releaseWheel() {
			if (wheel) link.input({ kind: "touch", phase: "up", ...wheel });
			wheel = undefined;
		}
		function scroll(e: WheelEvent) {
			if (!el || finger.current || e.ctrlKey || e.metaKey) return;
			e.preventDefault();
			const rect = el.getBoundingClientRect();
			if (!wheel) {
				const { x, y } = where(el, e);
				wheel = { x: Math.max(0.1, Math.min(0.9, x)), y: Math.max(0.15, Math.min(0.85, y)) };
				link.input({ kind: "touch", phase: "down", ...wheel });
			}
			const scale = e.deltaMode === 1 ? 16 : 1;
			wheel = {
				x: Math.max(0.04, Math.min(0.96, wheel.x - (e.deltaX * scale) / rect.width)),
				y: Math.max(0.06, Math.min(0.94, wheel.y - (e.deltaY * scale) / rect.height)),
			};
			link.input({ kind: "touch", phase: "move", ...wheel });
			window.clearTimeout(finish);
			if (wheel.x <= 0.04 || wheel.x >= 0.96 || wheel.y <= 0.06 || wheel.y >= 0.94) releaseWheel();
			else finish = window.setTimeout(releaseWheel, 80);
		}
		function end() {
			window.clearTimeout(finish);
			releaseWheel();
			if (finger.current) {
				if (finger.current.move !== undefined) cancelAnimationFrame(finger.current.move);
				link.input({ kind: "touch", phase: "up", ...finger.current.last });
				finger.current = null;
			}
		}
		el.addEventListener("wheel", scroll, { passive: false });
		window.addEventListener("blur", end);
		return () => {
			el.removeEventListener("wheel", scroll);
			window.removeEventListener("blur", end);
			end();
		};
	}, [link, busy]);
	const finish = (e: PointerEvent<HTMLButtonElement>) => {
		const down = finger.current;
		if (down?.id !== e.pointerId) return;
		if (down.move !== undefined) cancelAnimationFrame(down.move);
		const p = e.type === "pointerup" ? where(e.currentTarget, e) : down.last;
		link.input({ kind: "touch", phase: "up", ...p });
		finger.current = null;
	};
	function key(e: KeyboardEvent<HTMLButtonElement>) {
		if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || busy) return;
		if (e.key === "Escape") {
			link.control(false);
			e.currentTarget.blur();
		} else if (e.key === "Tab" || driver !== "me") return;
		else if (
			special.has(e.code) ||
			/^(Key[A-Z]|Digit\d|Period|Comma|Minus|Equal|Slash|Backslash|Semicolon|Quote|BracketLeft|BracketRight|Backquote)$/.test(
				e.code,
			)
		)
			link.input({ kind: "key", code: e.code, shift: e.shiftKey });
		else if (e.key.length === 1) link.input({ kind: "text", text: e.key });
		else return;
		e.stopPropagation();
		e.preventDefault();
	}
	return (
		<button
			type="button"
			ref={button}
			className={styles.touch}
			data-screen-touch=""
			data-driver={driver}
			aria-label={busy ? "기기 화면 보기" : "기기 화면 조작 · 누르거나 끌어 보세요"}
			onContextMenu={(e) => e.preventDefault()}
			onKeyDown={key}
			onPaste={(e) => {
				if (driver !== "me") return;
				const text = e.clipboardData.getData("text/plain");
				if (text) {
					e.preventDefault();
					link.input({ kind: "text", text: text.slice(0, 2048) });
				}
			}}
			onPointerDown={(e) => {
				if (e.button !== 0 || !e.isPrimary || finger.current) return;
				if (busy) {
					link.toast(
						driver === "agent" ? "직접 조작을 누르면 에이전트가 기다려요." : "다른 창에서 조작하고 있어요.",
					);
					return;
				}
				e.preventDefault();
				e.currentTarget.focus({ preventScroll: true });
				e.currentTarget.setPointerCapture(e.pointerId);
				const p = where(e.currentTarget, e);
				finger.current = { id: e.pointerId, last: p };
				link.input({ kind: "touch", phase: "down", ...p });
			}}
			onPointerMove={(e) => {
				const down = finger.current;
				if (!down || down.id !== e.pointerId) return;
				down.last = where(e.currentTarget, e);
				if (down.move !== undefined) return;
				down.move = requestAnimationFrame(() => {
					down.move = undefined;
					link.input({ kind: "touch", phase: "move", ...down.last });
				});
			}}
			onPointerUp={finish}
			onPointerCancel={finish}
			onLostPointerCapture={finish}
			onClick={(e) => {
				if (!busy && e.detail === 0 && driver === "free") link.control(true);
			}}
		/>
	);
}
