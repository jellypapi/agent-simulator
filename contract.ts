import {
	bool,
	int,
	lit,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { simulator } from "./plugin.ts";

export const PATH = simulator.route("watch");
export const Access = simulator.remote("access", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { attach: method(obj({}), obj({ url: str() })) },
});
export const names = ["list", "connect", "act", "capture", "release"] as const;
export const Tools = simulator.thing("tools", toolSwitches(names, "시뮬레이터 도구"));
export const id = str({ min: 1, max: 110 });
const run = str({ min: 1, max: 80 });
const coord = num({ min: 0, max: 1 });
export const GestureSchema = union([
	obj({ kind: lit("tap"), x: coord, y: coord }),
	obj({ kind: lit("swipe"), x: coord, y: coord, to: obj({ x: coord, y: coord }), ms: int({ min: 50, max: 2000 }) }),
	obj({ kind: lit("button"), key: oneOf("home", "apps", "back", "rotate", "wake") }),
	obj({ kind: lit("key"), code: str({ max: 30 }) }),
	obj({ kind: lit("text"), text: str({ min: 1, max: 2048 }) }),
]);
export const Boot = oneOf("standard", "light");
export const OwnApk = simulator.remote("build", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		preview: method(
			obj({
				machine: MachineId,
				folder: str({ min: 1, max: 4096 }),
				apk: str({ min: 1, max: 4096 }),
				ownBuild: lit(true),
				run,
				webView: opt(bool()),
			}),
			id,
		),
	},
});
export const Agents = simulator.remote("devices", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(obj({ machine: MachineId, run: opt(run) }), str()),
		connect: method(obj({ machine: MachineId, id, start: opt(Boot), run }), obj({ id, serial: str() })),
		act: method(obj({ machine: MachineId, id, gesture: GestureSchema, run })),
		capture: method(obj({ machine: MachineId, id, run }), str()),
		giveBack: method(obj({ machine: MachineId, id, run })),
		finishRun: method(obj({ run })),
	},
});
