// One-shot:    node query.mjs <root> symbol|references|at|impact|packages|check [argument]
// Persistent:  node query.mjs <root> serve     one JSON request per line: {"id":1,"method":"symbol","argument":"X"}
// MCP (stdio): node query.mjs <root> mcp       minimal, to measure the cost of the tool list
import { createInterface } from "node:readline";
import { open } from "./engine.mjs";

const [root, method, argument] = process.argv.slice(2);
const engine = await open(root);
const METHODS = new Set([
	"symbol",
	"references",
	"at",
	"impact",
	"packages",
	"check",
]);
const call = (name, arg) => {
	if (!METHODS.has(name)) throw new Error(`unknown method ${name}`);
	return engine[name](arg);
};
const TOOL = {
	name: "salesforce",
	description:
		"Semantic Salesforce source queries (Apex, LWC, objects). Places are path:line:column. `complete:false` or `undecided` means verify with text search.",
	inputSchema: {
		type: "object",
		properties: {
			method: {
				enum: [...METHODS],
				description:
					"symbol: declaration of Type, Type.member, Object__c.Field__c or c/component. references: uses of one. at: target at path:line:column. impact: what changes since a git revision reach. packages: boundaries. check: certain problems.",
			},
			argument: { type: "string" },
		},
		required: ["method"],
	},
};
if (method === "serve" || method === "mcp") {
	for await (const line of createInterface({ input: process.stdin })) {
		const { id, method: m, argument: a, params } = JSON.parse(line);
		const reply = (body) => process.stdout.write(`${JSON.stringify(body)}\n`);
		try {
			if (method === "serve") reply({ id, result: await call(m, a) });
			else if (m === "initialize")
				reply({
					jsonrpc: "2.0",
					id,
					result: {
						protocolVersion: params.protocolVersion,
						capabilities: { tools: {} },
						serverInfo: { name: "tatzeroko-prototype", version: "0" },
					},
				});
			else if (m === "tools/list")
				reply({ jsonrpc: "2.0", id, result: { tools: [TOOL] } });
			else if (m === "tools/call")
				reply({
					jsonrpc: "2.0",
					id,
					result: {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									await call(
										params.arguments.method,
										params.arguments.argument,
									),
								),
							},
						],
					},
				});
		} catch (error) {
			reply({ id, error: String(error) });
		}
	}
} else console.log(JSON.stringify(await call(method, argument)));
