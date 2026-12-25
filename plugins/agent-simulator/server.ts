// Minimal MCP stdio transport. No network listener, npm downloads or Pi
// dependency. Only tool calls can reach the device layer; only capture sends
// pixels across this boundary. No diagnostic output on stdout.
import { Agent, object, tools } from "./agent.ts";
import { explain, Notice } from "./core/machine.ts";

type Id = number | string;
type Params = Record<string, unknown>;
type Reply = (data: unknown) => void;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const validId = (id: unknown): id is Id =>
	(typeof id === "string" && id.length <= 256) || (typeof id === "number" && Number.isSafeInteger(id));
const invalid = { code: -32602, message: "Invalid request parameters" };
const cancelled = { code: -32800, message: "Request cancelled" };

export class StdioSession {
	#agent: Agent;
	#reply: Reply;
	#state: "new" | "starting" | "ready" | "closed" = "new";
	#supportsRoots = false;
	#active = new Map<Id, AbortController>();
	#roots?: { id: string; finish: (uris: string[]) => void };
	#seq = 0;
	constructor(reply: Reply, agent = new Agent()) {
		this.#agent = agent;
		this.#reply = reply;
	}
	#send(data: Params) {
		if (this.#state !== "closed") this.#reply({ jsonrpc: "2.0", ...data });
	}
	#rootList(signal: AbortSignal) {
		if (!this.#supportsRoots || this.#roots || signal.aborted) return Promise.resolve([]);
		return new Promise<string[]>((resolve) => {
			const id = `roots-${++this.#seq}`;
			const finish = (uris: string[]) => {
				if (this.#roots?.id !== id) return;
				clearTimeout(timer);
				signal.removeEventListener("abort", abort);
				this.#roots = undefined;
				resolve(uris);
			};
			const abort = () => finish([]);
			const timer = setTimeout(abort, 5000);
			this.#roots = { id, finish };
			signal.addEventListener("abort", abort, { once: true });
			this.#send({ id, method: "roots/list", params: {} });
		});
	}
	async receive(line: string) {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return this.#send({ id: null, error: { code: -32700, message: "Parse error" } });
		}
		if (!object(message) || message.jsonrpc !== "2.0")
			return this.#send({ id: null, error: { code: -32600, message: "Invalid request" } });
		const { id, method, params = {} } = message;
		if (method === undefined) {
			if (this.#roots && id === this.#roots.id) {
				const roots = object(message.result) ? message.result.roots : undefined;
				this.#roots.finish(
					Array.isArray(roots) && roots.length <= 64
						? roots.flatMap((r) => (object(r) && typeof r.uri === "string" ? [r.uri] : []))
						: [],
				);
			}
			return;
		}
		if (id === undefined) {
			if (method === "notifications/initialized" && this.#state === "starting") this.#state = "ready";
			if (method === "notifications/cancelled" && object(params) && validId(params.requestId))
				this.#active.get(params.requestId)?.abort();
			return;
		}
		if (!validId(id) || this.#active.has(id))
			return this.#send({ id: null, error: { code: -32600, message: "Invalid request id" } });
		const reply = (result: unknown) => this.#send({ id, result });
		const fail = (error: unknown) => this.#send({ id, error });
		if (!object(params)) return fail(invalid);
		if (method === "ping") return reply({});
		if (method === "initialize") {
			if (this.#state !== "new" || typeof params.protocolVersion !== "string") return fail(invalid);
			this.#state = "starting";
			this.#supportsRoots = object(params.capabilities) && object(params.capabilities.roots);
			return reply({
				protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
				capabilities: { tools: {} },
				serverInfo: { name: "agent-simulator", version: "0.1.0" },
				instructions:
					"Use a dedicated simulator and acquire one task lease. Build before connecting. Never poll capture. Release immediately after verification. APK preview is not Android verification.",
			});
		}
		if (this.#state !== "ready") return fail({ code: -32002, message: "Not initialized" });
		if (method === "tools/list") return reply({ tools });
		if (method !== "tools/call") return fail({ code: -32601, message: "Method not found" });
		const { name, arguments: args = {} } = params;
		if (typeof name !== "string" || !tools.some((t) => t.name === name) || !object(args)) return fail(invalid);
		if (this.#active.size >= 8) return fail({ code: -32000, message: "Too many outstanding requests" });
		const ac = new AbortController();
		this.#active.set(id, ac);
		try {
			const result = await this.#agent.call(name, args, ac.signal, () => this.#rootList(ac.signal));
			if (ac.signal.aborted) return fail(cancelled);
			reply(result);
		} catch (error) {
			if (ac.signal.aborted) return fail(cancelled);
			reply({
				isError: true,
				content: [{ type: "text", text: error instanceof Notice ? error.message : explain(error) }],
			});
		} finally {
			this.#active.delete(id);
		}
	}
	async close() {
		if (this.#state === "closed") return;
		this.#state = "closed";
		this.#roots?.finish([]);
		for (const op of this.#active.values()) op.abort();
		await this.#agent.close();
	}
}

function main() {
	const input = process.stdin,
		output = process.stdout;
	let closing = false,
		buffer = "";
	const shutdown = () => {
		if (closing) return;
		closing = true;
		input.destroy();
		void session.close().catch(() => {
			process.exitCode = 1;
		});
	};
	const session = new StdioSession((data) => {
		if (closing) return;
		if (output.writableLength > 36 * 1024 * 1024) return shutdown();
		if (!output.write(`${JSON.stringify(data)}\n`)) input.pause();
	});
	output.on("drain", () => {
		if (!closing) input.resume();
	});
	output.on("error", shutdown);
	input.setEncoding("utf8");
	input.on("data", (chunk: string) => {
		buffer += chunk;
		while (!closing) {
			const end = buffer.indexOf("\n");
			if (end < 0) break;
			if (end > 65536) return shutdown();
			const line = buffer.slice(0, end).trim();
			buffer = buffer.slice(end + 1);
			if (line) void session.receive(line).catch(shutdown);
		}
		if (buffer.length > 65536) shutdown();
	});
	for (const event of ["end", "error", "close"]) input.once(event, shutdown);
	for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.once(signal, shutdown);
}

if (import.meta.main) main();
