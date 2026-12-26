// Regenerates the standalone Client Worker template from the single source of truth
// (`worker/middle-worker/src/clientTemplate.js`).
//
//   node worker/scripts/build-client-template.mjs
//
// `worker/test/client-worker-embed.test.js` regenerates the same source in memory and
// asserts the checked-in file is byte-identical, so the two Workers can never drift.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, '..', 'nocode-client-worker', 'src', 'index.js');
const source = buildClientWorkerSource({ design: DEFAULT_DESIGN });

await writeFile(target, source, 'utf8');
console.log(`Wrote ${target} (${source.length} bytes).`);
