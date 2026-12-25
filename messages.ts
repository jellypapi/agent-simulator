import { simulator } from "./plugin.ts";
export const messages = simulator.messages({
	en: {
		problem: (why: string) => why,
		title: "Simulator",
		find: "iPhone, iOS, Android, emulator, APK, apksim",
		use: "Use the simulator",
		denied: "This simulator is unavailable here.",
		tools: "Simulator tools",
		list: "List devices",
		connect: "Show a device or preview your own APK",
		act: "Control a device",
		capture: "Capture a screen",
		release: "Release a device",
	},
	ko: {
		problem: (why: string) => why,
		title: "시뮬레이터",
		find: "아이폰, 안드로이드, 에뮬레이터, iPhone, iOS, Android, APK, 초경량, apksim",
		use: "시뮬레이터 사용",
		denied: "여기서는 시뮬레이터를 쓸 수 없어요.",
		tools: "시뮬레이터 도구",
		list: "기기 목록",
		connect: "기기 연결 및 자체 APK 미리보기",
		act: "기기 조작",
		capture: "화면 캡처",
		release: "기기 반납",
	},
});
