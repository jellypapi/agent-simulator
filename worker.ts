import {
	agentTool,
	arr,
	bool,
	type Context,
	contribute,
	defineFacet,
	described,
	int,
	lit,
	obj,
	oneOf,
	opt,
	str,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	chord,
	defineExtension,
	GenerationTask,
	hook,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	HarnessPlugins,
	SessionHarness,
	Shows,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Agents, Boot, GestureSchema, id, names, OwnApk, Tools } from "./contract.ts";
import { simulator } from "./plugin.ts";
import { FOLLOW } from "./plugins/agent-simulator/core/wire.ts";

const device = obj({
	id,
	platform: oneOf("ios", "android"),
	name: str(),
	runtime: str(),
	state: str(),
	mode: oneOf("standard", "light", "preview"),
	webView: opt(bool()),
	owned: bool(),
	viewers: int(),
	agent: str(),
	memory: opt(int()),
	idleUntil: opt(int()),
});
const ok = () => ({ output: [{ type: "text" as const, text: "OK" }], structuredOutput: { ok: true } });
export default defineFacet((host, self) => {
	switchesTools(self, Tools, {
		description:
			"For iPhone and Android tests on this Mac use list, connect, act, capture, release. Build first. Reuse your warm device; boot via connect only. Prefer light for quick UI checks, standard for existing apps, system services and final verification. Don't launch Device Hub; set EXACT_SHOW_SIMULATOR=0 with Exact. Release as soon as validation ends, before unrelated work. Each agent run has its own lease. Wait while a person drives. Offline APK UI previews are NOT Android validation.",
		names,
		seed: "시뮬레이터 도구",
	});
	contribute(host, simulator.id("automation"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		// A run can span many model/tool rounds. Durable publishes onRunEnd
		// once, before the next run, for answers, failures and cancellations.
		// Drop the local entry synchronously; the server matches the opaque
		// generation too, so a delayed notification can't release a new lease.
		const jobs = new Map<ConversationId, string>();
		const job = (conversation: ConversationId) => {
			const current = jobs.get(conversation);
			if (current) return current;
			const next = uuidv7();
			jobs.set(conversation, next);
			return next;
		};
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: simulator.id("work"),
				hooks: [
					hook(GenerationTask, {
						onRunEnd: async (_end, api, context) => {
							const run = jobs.get(api.conversationId);
							if (!run) return;
							jobs.delete(api.conversationId);
							// Never block or fail the answer on a disconnected server.
							// The server's independent lease timeout covers worker death.
							await chord(
								async (ctx) => (await ctx.get(Agents, { session })).finishRun({ run }, ctx),
								context,
							).catch(() => {});
						},
					}),
				],
			}),
		]);
		const location = async (conversation: ConversationId, context: Context) => {
			const where = await harness.value?.location(conversationKey(conversation), context);
			if (!where) throw new Error("simulator: this conversation has no machine");
			return where;
		};
		const here = async (conversation: ConversationId, context: Context) =>
			(await location(conversation, context)).machine;
		switchedTools(self, Tools, [
			defineTool({
				name: agentTool(Tools.name, "list"),
				description:
					"Available virtual devices on the session Mac. state: on, off, starting, stopping. memory in bytes; idleUntil is the latest warm reuse deadline in Unix ms. Reuse your matching idle device by id, without start. Never select somebody else's active test.",
				parameters: obj({}),
				structuredOutputSchema: arr(device),
				replay: "safe",
				execute: async (_args, api, context) => {
					const machine = await here(api.conversationId, context);
					const answer = await chord(
						async (ctx) =>
							(await ctx.get(Agents, { session })).list({ machine, run: jobs.get(api.conversationId) }, ctx),
						context,
					);
					return { output: [{ type: "text" as const, text: answer }], structuredOutput: JSON.parse(answer) };
				},
			}),
			defineTool({
				name: agentTool(Tools.name, "connect"),
				description:
					"Show beside the chat. Connect again each run before using a serial; this wakes idle Android. If off, pass {id,start}. Prefer light for quick UI checks (separate iPhone, iOS 18.5+ with SimSlim; temporary Android). Use standard for existing apps, notifications or final checks. Install on the returned serial, not the template. Or use {apk,ownBuild:true} ONLY on a trusted APK you built in this session folder; never a downloaded or third-party APK. This runs code locally in a Mac sandbox for a UI preview, NOT Android verification. Use the returned id; only real simulators have a serial. Release when done. A person can take over.",
				parameters: obj({
					id: opt(id),
					start: opt(described(Boot, "Only to boot. Light for UI iteration, standard for fidelity.")),
					apk: opt(
						described(
							str({ min: 1, max: 4096 }),
							"Path to your own single .apk inside this Mac session's folder, instead of id/start.",
						),
					),
					ownBuild: opt(described(bool(), "Explicitly attest this is a trusted local build; required for apk.")),
					webView: opt(
						described(
							bool(),
							"For a trusted local build needing offline WebView only. Default off. Uses Mac WebKit and the local apksim sandbox with localhost access. Never use outside APK preview.",
						),
					),
				}),
				structuredOutputSchema: obj({ id, serial: opt(str()), preview: opt(lit(true)), note: opt(str()) }),
				replay: "unsafe",
				execute: async (args, api, context) => {
					const { machine, folder } = await location(api.conversationId, context);
					const run = job(api.conversationId);
					const result = await chord(async (ctx) => {
						if (args.apk !== undefined) {
							if (args.id || args.start || args.ownBuild !== true)
								throw new Error(
									"Use {apk, ownBuild:true} only with an APK you built; do not pass id or start.",
								);
							const apkId = await (await ctx.get(OwnApk, { session })).preview(
								{ machine, folder, apk: args.apk, ownBuild: true, webView: args.webView, run },
								ctx,
							);
							return { id: apkId, serial: "" };
						}
						if (!args.id || args.ownBuild !== undefined || args.webView !== undefined)
							throw new Error("Choose a device id or provide a trusted own APK.");
						return (await ctx.get(Agents, { session })).connect(
							{ id: args.id, start: args.start, machine, run },
							ctx,
						);
					}, context);
					const value = result.serial
						? result
						: {
								id: result.id,
								preview: true as const,
								note: "UI PREVIEW ONLY. No adb/Google Play services or external network. API 37 simulation. WebView off by default; if enabled, Mac WebKit not Chromium. Check list for webView. Use a standard emulator for validation.",
							};
					await chord(
						async (ctx) =>
							(await ctx.get(Shows, {})).showPart({ part: simulator.id("pane"), value: FOLLOW + value.id }, ctx),
						context,
					);
					return { output: [{ type: "text" as const, text: JSON.stringify(value) }], structuredOutput: value };
				},
			}),
			defineTool({
				name: agentTool(Tools.name, "act"),
				description:
					"One action on the connected device. Coordinates normalized 0..1 in the upright preview. key uses KeyboardEvent.code. Never submit secrets. OK only acknowledges the helper. Verify with capture before retrying; never blindly repeat a tap.",
				parameters: obj({ id, gesture: GestureSchema }),
				structuredOutputSchema: obj({ ok: bool() }),
				replay: "unsafe",
				execute: async (args, api, context) => {
					const machine = await here(api.conversationId, context);
					await chord(
						async (ctx) =>
							(await ctx.get(Agents, { session })).act({ ...args, machine, run: job(api.conversationId) }, ctx),
						context,
					);
					return ok();
				},
			}),
			defineTool({
				name: agentTool(Tools.name, "capture"),
				description:
					"One PNG from the leased device. For apk: ids, this is a preview, not an Android screenshot. Pass its image to image(). No continuous recording or saving.",
				parameters: obj({ id }),
				structuredOutputSchema: obj({ image: obj({ type: lit("image"), mimeType: str(), data: str() }) }),
				replay: "safe",
				execute: async (args, api, context) => {
					const machine = await here(api.conversationId, context);
					const data = await chord(
						async (ctx) =>
							(await ctx.get(Agents, { session })).capture(
								{ ...args, machine, run: job(api.conversationId) },
								ctx,
							),
						context,
					);
					const image = { type: "image" as const, mimeType: "image/png", data };
					return { output: [image], structuredOutput: { image } };
				},
			}),
			defineTool({
				name: agentTool(Tools.name, "release"),
				description:
					"Release this run's control as soon as validation is done. Automatic on run end or after 3 minutes of tool inactivity. Build first, then connect. Use the same id to reconnect while warm. Idle shutdown: light iPhone 3 min, standard iPhone 90s, Android 2 min, APK 30s. Memory pressure can shorten this.",
				parameters: obj({ id }),
				structuredOutputSchema: obj({ ok: bool() }),
				replay: "safe",
				execute: async (args, api, context) => {
					const machine = await here(api.conversationId, context);
					await chord(
						async (ctx) =>
							(await ctx.get(Agents, { session })).giveBack(
								{ ...args, machine, run: job(api.conversationId) },
								ctx,
							),
						context,
					);
					return ok();
				},
			}),
		]);
	});
});
