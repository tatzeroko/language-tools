// How much does expression resolution cover, and how often does it contradict itself?
// A contradiction: the receiver is a workspace type whose supertypes are all known, yet
// the member does not exist on it. Valid code has none, so each is a wrong type or a gap.
import { readFileSync } from "node:fs";
import { require } from "./common.mjs";

const {
	scanWorkspace,
	ApexIndex,
	FileResolver,
} = require("../../packages/core/dist/index.js");
for (const root of process.argv.slice(2)) {
	const scan = await scanWorkspace([root]);
	const ix = new ApexIndex(scan.model);
	const text = new Map(scan.apexFiles.map((f) => [f, readFileSync(f, "utf8")]));
	for (const [f, t] of text) ix.update(f, t);
	const complete = (it, seen = new Set()) => {
		if (seen.has(it.type)) return true;
		seen.add(it.type);
		return it.type.superTypes.every((s) => {
			const r = ix.resolveType(s, it.file);
			return r.length === 1 && complete(r[0], seen);
		});
	};
	const BUILTIN =
		/^(tostring|equals|hashcode|clone|name|ordinal|values|valueof|getmessage|class|this|adderror|gettypename|getstacktracestring|getcause|getlinenumber|setmessage|initcause)$/i;
	const s = {
		accesses: 0,
		workspaceMember: 0,
		type: 0,
		platformReceiver: 0,
		unknownReceiver: 0,
		ambiguous: 0,
		contradictions: 0,
	};
	const samples = [];
	const t0 = performance.now();
	for (const [f, t] of text) {
		const r = new FileResolver(ix, f, t);
		for (const tok of r.memberAccesses()) {
			s.accesses++;
			const res = r.resolveToken(tok);
			if (res.references.length > 1) s.ambiguous++;
			if (res.references[0]?.kind === "member") s.workspaceMember++;
			else if (res.references[0]?.kind === "type") s.type++;
			else if (!res.receiver) s.unknownReceiver++;
			else {
				const target = ix.resolveType(res.receiver.type, res.receiver.file);
				const name = t.slice(r.tokens.start[tok], r.tokens.end[tok]);
				if (
					!res.receiver.type.endsWith("[]") &&
					target.length === 1 &&
					!BUILTIN.test(name) &&
					complete(target[0])
				) {
					s.contradictions++;
					if (samples.length < 8)
						samples.push(
							`${f.split("/").pop()}:${t.slice(0, r.tokens.start[tok]).split("\n").length} ${res.receiver.type}.${name}`,
						);
				} else s.platformReceiver++;
			}
		}
	}
	console.log(
		root.split("/").pop(),
		s,
		`${Math.round(performance.now() - t0)}ms`,
	);
	for (const x of samples) console.log("   ", x);
}
