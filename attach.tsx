import type { AttacherProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";

// Mark just the drop zone for this exact session & conversation. Don't add a
// toolbar button (a phone has only two slots), don't touch other drafts, don't
// send a message. Pi's own Files part handles the upload and its permissions.
const zones = new Map<string, Set<HTMLElement>>();
const none = { kind: "none", why: "여기서는 파일을 첨부할 수 없어요." } as const;
export function Marker({ where, report }: AttacherProps) {
	const marker = useRef<HTMLSpanElement>(null);
	const key = where.session && where.conversation ? `${where.session}/${where.conversation}` : "";
	useLayoutEffect(() => {
		report(none);
		const zone = marker.current?.closest<HTMLElement>("[data-attach-drop]");
		if (!key || !zone) return;
		const places = zones.get(key) ?? new Set<HTMLElement>();
		places.add(zone);
		zones.set(key, places);
		return () => {
			places.delete(zone);
			if (!places.size) zones.delete(key);
		};
	}, [key, report]);
	return key ? <span hidden ref={marker} /> : null;
}
export function attach(key: string, file: File) {
	const found = zones.get(key);
	if (found?.size !== 1) return false;
	const zone = [...found][0];
	const transfer = new DataTransfer();
	transfer.items.add(file);
	const event = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer });
	zone.dispatchEvent(event);
	return event.defaultPrevented;
}
