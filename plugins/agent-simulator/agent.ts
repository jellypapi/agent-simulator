import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME, Notice } from "./core/machine.ts";
import { Rack } from "./core/rack.ts";
import { validGesture, validId } from "./core/wire.ts";
import { NativeView } from "./viewer/bridge.ts";

type Args = Record<string, unknown>;
export function object(value: unknown): value is Args {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
function fields(args: Args, allowed: string[]) {
	if (Object.keys(args).some((key) => !allowed.includes(key))) throw new Notice("Unexpected tool argument.");
}
const id = { type: "string", description: "Exact device id returned by list or connect." };
const lease = { type: "string", description: "Task handle from this connection's connect result." };
const axis = { type: "number", minimum: 0, maximum: 1 };
const schema = (properties: Args, required: string[] = []) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
});
const leased = schema({ id, lease }, ["id", "lease"]);
export const tools = [
	{
		name: "list",
		description:
			"List virtual devices on this Mac, not physical phones. Do not pick somebody else's device. Does not start a device.",
		inputSchema: schema({}),
		annotations: { readOnlyHint: true },
	},
	{
		name: "connect",
		description:
			"Acquire a simulator for one task. Reuse your warm id without start. Only boot when requested; prefer light on a separate iPhone for quick UI checks (iOS 18.5+), standard for existing apps, system services or final verification. Set viewer:true only if the user wants a local watch/takeover window. Alternatively supply apk and ownBuild:true ONLY for a trusted APK built in the user's workspace. Runs app code locally; preview is not Android verification. Always release.",
		inputSchema: schema({
			id,
			start: { type: "string", enum: ["standard", "light"] },
			viewer: { type: "boolean" },
			apk: { type: "string", maxLength: 4096, description: "Single .apk in a client-provided project root." },
			ownBuild: { type: "boolean", description: "Explicit user trust in this local build is required." },
			webView: {
				type: "boolean",
				description:
					"Opt in only with explicit permission. Uses local WebKit with localhost access; off by default.",
			},
		}),
	},
	{
		name: "act",
		description:
			"One normalized upright tap, swipe, hardware button, KeyboardEvent.code key or text entry. Never enter secrets. Check the outcome with capture.",
		inputSchema: schema(
			{
				id,
				lease,
				gesture: schema(
					{
						kind: { type: "string", enum: ["tap", "swipe", "button", "key", "text"] },
						x: axis,
						y: axis,
						to: schema({ x: axis, y: axis }, ["x", "y"]),
						ms: { type: "integer", minimum: 50, maximum: 2000 },
						key: { type: "string", enum: ["home", "back", "apps", "rotate", "wake"] },
						code: { type: "string" },
						shift: { type: "boolean" },
						text: { type: "string", minLength: 1, maxLength: 2048 },
					},
					["kind"],
				),
			},
			["id", "lease", "gesture"],
		),
	},
	{
		name: "capture",
		description:
			"Return one original PNG from the current lease. Never poll. Avoid private content. APK preview images are not Android screenshots.",
		inputSchema: leased,
		annotations: { readOnlyHint: true },
	},
	{
		name: "release",
		description:
			"Return control immediately after testing, even on failure. An idle plugin-owned device may stay warm briefly. External devices are not shut down.",
		inputSchema: leased,
	},
];

function json(data: Args) {
	return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

export async function projectFor(path: string, roots: string[], override = process.env.AGENT_SIMULATOR_PROJECT) {
	// The agent can select a file, never grant itself access to a new root.
	const requested = override
		? [override]
		: roots.flatMap((uri) => {
				try {
					const url = new URL(uri);
					return url.protocol === "file:" && !url.host ? [fileURLToPath(url)] : [];
				} catch {
					return [];
				}
			});
	const home = await realpath(HOME);
	const directories = new Set<string>();
	for (const folder of requested) {
		if (!isAbsolute(folder)) continue;
		const dir = await realpath(folder).catch(() => undefined);
		if (!dir || dir === sep || dir === home || home.startsWith(dir + sep)) continue;
		if (isAbsolute(path)) {
			// /var and /private/var are common spellings of the same Mac path.
			// localBuild still checks the resolved file inside the canonical root.
			if (
				![folder, dir].some((root) => {
					const rel = relative(root, path);
					return !!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
				})
			)
				continue;
		}
		directories.add(dir);
	}
	if (directories.size !== 1)
		throw new Notice(
			"APK preview needs one matching, trusted project root. Supply a file within an MCP workspace root or configure AGENT_SIMULATOR_PROJECT outside the agent.",
		);
	return [...directories][0];
}

type Active = { id: string; lease: string };
type View = Pick<NativeView, "close" | "open" | "controlled">;
type Viewer = (session: string, rack: Rack, id: string) => View;

// One stdio connection, one active task. A lease is a generation fence: a
// delayed release or action must not affect a later task on the same device.
export class Agent {
	readonly session = randomUUID();
	#rack: Rack;
	#active?: Active;
	#connecting = false;
	#view?: View;
	#viewer: Viewer;
	constructor(rack = new Rack(), viewer: Viewer = (s, r, id) => new NativeView(s, r, id)) {
		this.#rack = rack;
		this.#viewer = viewer;
	}
	async call(name: string, args: Args, signal: AbortSignal, roots: () => Promise<string[]>) {
		const rack = this.#rack,
			session = this.session;
		signal.throwIfAborted();
		if (rack.closed) throw new Notice("The simulator session has closed.");
		const active = this.#active;
		if (name === "list") {
			fields(args, []);
			await rack.refresh();
			return json({ devices: rack.devices(session, active?.lease), missing: rack.missing });
		}
		if (name === "connect") {
			fields(args, ["id", "start", "viewer", "apk", "ownBuild", "webView"]);
			if (this.#view?.controlled) throw new Notice("A person is using this viewer. Wait for handback.");
			if (this.#connecting || (active && rack.devices(session, active.lease).some((d) => d.agent === "mine")))
				throw new Notice("This connection already has a task. Release it before connecting again.");
			if (args.viewer !== undefined && typeof args.viewer !== "boolean")
				throw new Notice("viewer must be a boolean.");
			// A prior task's review window must not silently follow this task.
			this.#view?.close();
			this.#view = undefined;
			this.#connecting = true;
			const run = randomUUID();
			let app: Awaited<ReturnType<Rack["prepare"]>> | undefined;
			try {
				let target: string;
				const mode = args.start;
				if (args.apk !== undefined) {
					if (
						typeof args.apk !== "string" ||
						!args.apk ||
						args.apk.length > 4096 ||
						args.id !== undefined ||
						mode !== undefined ||
						args.ownBuild !== true ||
						(args.webView !== undefined && typeof args.webView !== "boolean")
					)
						throw new Notice("Specify only a trusted project APK, ownBuild:true and optional webView or viewer.");
					const folder = await projectFor(args.apk, process.env.AGENT_SIMULATOR_PROJECT ? [] : await roots());
					signal.throwIfAborted();
					app = await rack.prepare(session, { folder, path: args.apk, webView: args.webView }, signal);
					target = await rack.preview(app);
				} else {
					if (
						!validId(args.id) ||
						args.webView !== undefined ||
						args.ownBuild !== undefined ||
						(mode !== undefined && mode !== "light" && mode !== "standard")
					)
						throw new Notice("Use a listed id and optionally start: standard or light.");
					target = args.id;
				}
				const unit = await rack.connect(session, target, mode, run, signal);
				signal.throwIfAborted();
				const current = { id: unit.id, lease: run };
				const details = unit.preview
					? {
							preview: true,
							webView: !!unit.preview.webView,
							note: "APK UI preview only. No adb serial. Not Android verification.",
						}
					: { serial: unit.android?.serial ?? unit.key };
				let viewer = false;
				if (args.viewer) {
					const next = this.#viewer(session, rack, unit.id);
					try {
						await next.open();
						signal.throwIfAborted();
						this.#view = next;
						viewer = true;
					} catch (error) {
						next.close();
						throw error;
					}
				}
				this.#active = current;
				return json({ ...current, ...details, viewer });
			} catch (error) {
				rack.finishRun(session, run);
				if (app) await app.close();
				throw error;
			} finally {
				this.#connecting = false;
			}
		}
		fields(args, name === "act" ? ["id", "lease", "gesture"] : ["id", "lease"]);
		if (!active || active.id !== args.id || active.lease !== args.lease)
			throw new Notice("Connect first and use the current id and lease.");
		const { id, lease } = active;
		if (name === "release") {
			rack.finishRun(session, lease);
			this.#active = undefined;
			return json({ ok: true });
		}
		const cancel = () => rack.finishRun(session, lease);
		signal.addEventListener("abort", cancel, { once: true });
		try {
			if (name === "capture") {
				const bytes = await rack.agentCapture(session, id, lease);
				signal.throwIfAborted();
				const content = [{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }];
				return {
					content: id.startsWith("apk:")
						? [{ type: "text", text: "APK UI preview only; not Android verification." }, ...content]
						: content,
				};
			}
			if (name !== "act" || !object(args.gesture)) throw new Notice("Expected a supported gesture.");
			const g = args.gesture.kind === "key" ? { shift: false, ...args.gesture } : args.gesture;
			if (!validGesture(g) || g.kind === "touch") throw new Notice("Invalid gesture or screen coordinates.");
			await rack.agentInput(session, id, g, lease);
			signal.throwIfAborted();
			return json({ ok: true });
		} finally {
			signal.removeEventListener("abort", cancel);
		}
	}
	async close() {
		this.#view?.close();
		await this.#rack.close();
	}
}
