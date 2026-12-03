// Prints the generated probe set of each corpus (counts, or the full list with --full).
//   node probes.mjs --corpora <folder> [--corpora <folder>] [--only NPSP,EDA] [--full]

import { resolveCorpora } from "./corpora.mjs";
import { parseArgs } from "./lib/args.mjs";
import { generateProbes } from "./lib/probes.mjs";

const args = parseArgs();
for (const corpus of resolveCorpora(args.corpora, args.only)) {
	const started = performance.now();
	const result = generateProbes(corpus.path, { limit: args.probeLimit });
	const kinds = {};
	for (const p of result.probes) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
	if (args.full)
		console.log(JSON.stringify({ corpus: corpus.name, ...result }, null, 1));
	else
		console.log(
			corpus.name,
			JSON.stringify({
				projects: result.projects,
				candidates: result.candidates,
				sampled: kinds,
			}),
			`${Math.round(performance.now() - started)}ms`,
		);
}
