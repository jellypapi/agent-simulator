import {
	type Admission,
	type AdmitSelf,
	allow,
	checkValue,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	SessionId,
	until,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { abortWhenLost, admitOwner, givesTo, Http, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Access, Agents, names, OwnApk, PATH, Tools } from "./contract.ts";
import { messages } from "./messages.ts";
import { Window } from "./peer.ts";
import { simulator } from "./plugin.ts";
import { explain, Notice } from "./plugins/agent-simulator/core/machine.ts";
import { Rack } from "./plugins/agent-simulator/core/rack.ts";
import { validGesture } from "./plugins/agent-simulator/core/wire.ts";

const switches = simulator.thingValue(Tools, "switches", switchesValue(names));

function ownWorker(
	{ session }: { session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const rejected = deny("simulator: only this session's worker");
	if (principal.kind !== "worker" || principal.session !== session) return constant(rejected);
	const role = givesTo(self, session, { kind: "agent", session });
	return self.derive([role], ([given]) => (Object.hasOwn(given, session) ? allow({}) : rejected));
}
function noAccess() {
	return forbidden("simulator: access denied", { message: messages.message("denied") });
}
async function action<T>(work: () => Promise<T>) {
	try {
		return await work();
	} catch (e) {
		throw invalid("args", `simulator: ${explain(e)}`, { message: messages.message("problem", explain(e)) });
	}
}
export default defineFacet((host) => {
	const rack = new Rack();
	const checkWork = (self: Pick<AdmitSelf, "get">, session: SessionId) => {
		const things = self.get(Things, {});
		const local = self.get(OneThing, { kind: ThisDevice.name });
		const caller = { kind: "agent" as const, session };
		const check = async (machine: MachineId, ctx: Parameters<typeof machineAnswer>[4]) => {
			const here = await until(local.thing, (x) => x !== undefined, ctx);
			if (machine !== here || rack.closed) throw noAccess();
			checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, ctx));
		};
		return check;
	};
	serveToolSwitches(host, Tools, names, switches);
	host.serve(
		Access,
		({ session }, _p, _grant, self) => {
			const signIns = self.get(SignIns, {});
			return {
				attach: (_request, ctx) => {
					const p = ctx.principal;
					if (p?.kind !== "person" || p.signIn === undefined) throw noAccess();
					return signIns.urlToken({ signIn: p.signIn, path: `${PATH}/${encodeURIComponent(session)}` }, ctx);
				},
			};
		},
		{ admit: admitOwner },
	);
	contribute(host, simulator.id("sockets"), (self) => {
		self.open(
			async () => rack,
			(r) => r.close(),
		);
		self.contribute(Http, {
			sockets: {
				[`${PATH}/:session`]: async (socket, request, ctx) => {
					const id = request.params.session;
					if (checkValue(SessionId, id) !== undefined || ctx.principal?.kind !== "person" || rack.closed) {
						socket.close(4403, "denied");
						return;
					}
					const session = id as SessionId;
					const access = await ctx.get(Access, { session }).catch(() => undefined);
					if (!access || socket.readyState !== socket.OPEN) {
						access?.release();
						socket.close(4403, "denied");
						return;
					}
					const lost = new AbortController();
					const page = new Window(session, socket, rack);
					socket.once("close", () => {
						lost.abort();
						access.release();
					});
					lost.signal.addEventListener(
						"abort",
						() => {
							page.close();
							if (socket.readyState === socket.OPEN) socket.close(4403, "denied");
						},
						{ once: true },
					);
					abortWhenLost(access, "attach", lost, ctx);
					if (!lost.signal.aborted) page.open();
				},
			},
		});
	});
	// Server side authorization independent of the UI. The caller must be this
	// session's own worker with Work on this Mac, not just any agent on the Pi.
	host.serve(
		OwnApk,
		({ session }, _principal, _grant, self) => {
			const work = checkWork(self, session);
			return {
				preview: async ({ machine, folder, apk, webView, run }, ctx) => {
					const check = () => work(machine, ctx);
					await check();
					const signal = ctx.abortSignal ?? new AbortController().signal;
					const app = await action(() => rack.prepare(session, { folder, path: apk, webView }, signal));
					try {
						await check();
						await action(() => rack.preview(app));
						await check();
						signal.throwIfAborted();
						await action(() => rack.connect(session, app.id, undefined, run, signal));
						return app.id;
					} catch (e) {
						await app.close();
						throw e;
					}
				},
			};
		},
		{ admit: ownWorker },
	);
	host.serve(
		Agents,
		({ session }, _p, _grant, self) => {
			const check = checkWork(self, session);
			return {
				list: async ({ machine, run }, ctx) => {
					await check(machine, ctx);
					await rack.refresh();
					return JSON.stringify(rack.devices(session, run ?? ""));
				},
				connect: async ({ machine, id, start, run }, ctx) => {
					await check(machine, ctx);
					const unit = await action(() => rack.connect(session, id, start, run, ctx.abortSignal));
					return { id: unit.id, serial: unit.preview ? "" : (unit.android?.serial ?? unit.key) };
				},
				act: async ({ machine, id, gesture, run }, ctx) => {
					await check(machine, ctx);
					await action(async () => {
						const g = gesture.kind === "key" ? { ...gesture, shift: false } : gesture;
						if (!validGesture(g)) throw new Notice("지원하지 않는 입력이에요.");
						await rack.agentInput(session, id, g, run);
					});
					return null;
				},
				capture: async ({ machine, id, run }, ctx) => {
					await check(machine, ctx);
					return (await action(() => rack.agentCapture(session, id, run))).toString("base64");
				},
				giveBack: async ({ machine, id, run }, ctx) => {
					await check(machine, ctx);
					rack.release(session, id, run);
					return null;
				},
				// This session's admitted worker can only surrender its own
				// matching lease, even after it stopped holding machine Work.
				finishRun: async ({ run }) => {
					rack.finishRun(session, run);
					return null;
				},
			};
		},
		{ admit: ownWorker },
	);
});
