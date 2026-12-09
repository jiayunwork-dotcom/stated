// Copyright 2023 Cisco Systems, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Runs after tsc and webpack. Rewrites every source map under dist/ so the
// published package never leaks build-machine paths (absolute or file:/data:
// URLs, including inline maps) and every TypeScript source from src/ is
// reachable, relative to the package, at dist/<source> with sourcesContent
// matching the shipped file byte for byte.

import fs from 'fs';
import path from 'path';
import {
    distRoot,
    listMapFiles,
    normalizeMap,
    listShippedTypeScriptSources,
    canonicalNameFromMapSource,
} from './source-map-tools.mjs';

if (!fs.existsSync(distRoot)) {
    console.error(`fix-source-maps: ${distRoot} does not exist; run the build first`);
    process.exit(1);
}

const maps = listMapFiles(distRoot);
if (maps.length === 0) {
    console.error('fix-source-maps: no source maps found under dist/');
    process.exit(1);
}

for (const mapFile of maps) {
    await normalizeMap(mapFile);
}

// Every shipped TypeScript source must be represented by at least one map and
// every src/ source referenced by a map must exist on disk in dist/.
const shipped = new Set(listShippedTypeScriptSources());
const referenced = new Set();
for (const mapFile of maps) {
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    for (const source of map.sources) {
        const canonical = canonicalNameFromMapSource(mapFile, source);
        if (canonical && (canonical.startsWith('src/') || canonical === 'stated.ts') && canonical.endsWith('.ts')) {
            referenced.add(canonical);
        }
    }
}
const unreferenced = [...shipped].filter((s) => !referenced.has(s));
if (unreferenced.length > 0) {
    console.error(`fix-source-maps: shipped TypeScript sources without any map reference:\n  ${unreferenced.join('\n  ')}`);
    process.exit(1);
}
const missing = [...referenced].filter((s) => {
    const onDisk = s === 'stated.ts' ? path.join(distRoot, 'stated.ts') : path.join(distRoot, s);
    return !fs.existsSync(onDisk);
});
if (missing.length > 0) {
    console.error(`fix-source-maps: map references sources missing from dist/:\n  ${missing.join('\n  ')}`);
    process.exit(1);
}

console.log(`fix-source-maps: normalized ${maps.length} source map(s), ${referenced.size} TypeScript source(s)`);
