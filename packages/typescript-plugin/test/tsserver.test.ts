import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const packageRoot = path.resolve(__dirname, "..");

/** "Cannot find module"; TS 5 and 6 word it differently for default settings. */
const UNRESOLVED = [2307, 2792];

/** A real tsserver with the built plugin, as editors run it. */
class TsServer {
	private readonly child: ChildProcess;
	private readonly waiting = new Map<number, (body: unknown) => void>();
	private buffer = "";
	private seq = 0;

	constructor(probe: string) {
		this.child = spawn(process.execPath, [
			require.resolve("typescript/lib/tsserver.js"),
			"--disableAutomaticTypingAcquisition",
			"--globalPlugins",
			"@tatzeroko/typescript-plugin",
			"--pluginProbeLocations",
			probe,
			"--allowLocalPluginLoads",
		]);
		this.child.stdout?.on("data", (chunk) => {
			this.buffer += chunk;
			const lines = this.buffer.split("\n");
			this.buffer = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.startsWith("{")) continue;
				const message = JSON.parse(line);
				if (message.type !== "response") continue;
				this.waiting.get(message.request_seq)?.(message);
			}
		});
	}

	send(command: string, args: unknown) {
		const seq = ++this.seq;
		const line = JSON.stringify({
			seq,
			type: "request",
			command,
			arguments: args,
		});
		this.child.stdin?.write(`${line}\n`);
		return seq;
	}

	// biome-ignore lint/suspicious/noExplicitAny: protocol bodies vary by command
	ask(command: string, args: unknown): Promise<any> {
		return new Promise((resolve) => {
			this.waiting.set(this.send(command, args), resolve);
		});
	}

	dispose() {
		this.child.kill();
	}
}

describe("plugin in tsserver", () => {
	let root: string;
	let server: TsServer;
	const at = (file: string) => path.join(root, file);
	const write = (file: string, text: string) => {
		fs.mkdirSync(path.dirname(at(file)), { recursive: true });
		fs.writeFileSync(at(file), text);
		return at(file);
	};
	const errors = async (file: string) =>
		(await server.ask("semanticDiagnosticsSync", { file })).body.map(
			(d: { code: number }) => d.code,
		);

	beforeEach(() => {
		root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tz ts ")));
		const scope = at("probe/node_modules/@tatzeroko");
		fs.mkdirSync(scope, { recursive: true });
		fs.symlinkSync(
			packageRoot,
			path.join(scope, "typescript-plugin"),
			"junction",
		);
		write("w/sfdx-project.json", "{}");
		// No `extends`: what the Salesforce extension generates, plus checkJs.
		write(
			"w/app/lwc/jsconfig.json",
			'{"compilerOptions":{"checkJs":true,"target":"es2022","module":"esnext","types":[]},"include":["**/*","../../.sfdx/typings/lwc/**/*.d.ts"]}',
		);
		write(
			"w/.sfdx/typings/lwc/apex/Ctl.d.ts",
			'declare module "@salesforce/apex/Ctl.find" { export default function find(): Promise<any>; }',
		);
		server = new TsServer(at("probe"));
	});

	afterEach(() => {
		server.dispose();
		fs.rmSync(root, { recursive: true, force: true });
	});

	const generate = () => {
		write(
			"w/.tatzeroko/types/apex/Ctl.find.d.ts",
			"export default function find(params: { q: string }): Promise<number>;\n",
		);
		write(
			"w/.tatzeroko/tsconfig.json",
			'{"compilerOptions":{"paths":{"@salesforce/apex/*":["./types/apex/*"],"c/btn":["../more/lwc/btn/btn"]}}}',
		);
	};
	const source =
		'import find from "@salesforce/apex/Ctl.find";\nimport { a } from "c/btn";\nfind({ q: 1 });\na;\n';

	it("resolves Apex over sfdx stubs, and components outside the config folder", async () => {
		generate();
		write("w/more/lwc/btn/btn.js", "export const a = 1;");
		const file = write("w/app/lwc/main/main.js", source);
		server.send("open", { file });
		expect(await errors(file)).toEqual([2322]);
		const { body } = await server.ask("definition", {
			file,
			line: 4,
			offset: 1,
		});
		expect(body[0].file).toMatch(/more\/lwc\/btn\/btn\.js$/);
	}, 20000);

	it("picks up modules generated after the file was opened", async () => {
		const file = write("w/app/lwc/main/main.js", source);
		server.send("open", { file });
		expect(UNRESOLVED).toContain((await errors(file))[0]);
		generate();
		write("w/more/lwc/btn/btn.js", "export const a = 1;");
		const reply = await server.ask("_tatzeroko/reload", {});
		expect(reply.success).toBe(true);
		expect(await errors(file)).toEqual([2322]);
	}, 20000);

	it("leaves files outside Salesforce projects alone", async () => {
		const file = write(
			"other/a.ts",
			'import "c/btn-missing"; import x from "c/y"; x;\n',
		);
		server.send("open", { file });
		expect(UNRESOLVED).toContain((await errors(file))[0]);
	}, 20000);
});
