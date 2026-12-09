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

// npm "prepack" gate. Runs before `npm pack`/`npm publish` and fails the
// packaging (so no tarball is produced) when the build would leak the build
// machine's absolute paths or file:/data: URLs, when a map points at a
// project source that is not shipped, or when a TypeScript source inside
// dist/ has been replaced after the build.

import fs from 'fs';
import path from 'path';
import {
    distRoot,
    projectRoot,
    listMapFiles,
    isAbsoluteOrUrl,
    canonicalNameFromMapSource,
} from './source-map-tools.mjs';

const errors = [];
const fail = (message) => errors.push(message);

if (!fs.existsSync(distRoot)) {
    fail(`dist/ is missing; run "npm run build" before packing`);
} else {
    const codeFiles = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (/\.(js|cjs|mjs|d\.ts)$/.test(entry.name)) {
                codeFiles.push(full);
            }
        }
    };
    walk(distRoot);

    // 1. No inline maps and no sourceMappingURL pointing at absolute/URL paths.
    for (const file of codeFiles) {
        const text = fs.readFileSync(file, 'utf8');
        const rel = path.relative(projectRoot, file);
        const inlineMatches = text.match(/sourceMappingURL=data:[^\s*]*/g);
        if (inlineMatches) {
            fail(`${rel} contains an inline source map (data: URL)`);
        }
        const refMatches = text.match(/\/\/[#@]\s*sourceMappingURL=(\S+)/g) || [];
        for (const ref of refMatches) {
            const url = ref.split('=').slice(1).join('=');
            if (isAbsoluteOrUrl(url)) {
                fail(`${rel} references a non-relative source map: ${url}`);
            } else {
                const target = path.resolve(path.dirname(file), url);
                if (!fs.existsSync(target)) {
                    fail(`${rel} references missing source map ${url}`);
                }
            }
        }
    }

    // 2. Every map must be self-contained relative to the package. Sources are
    //    stored relative to the map's own directory; resolving them must land
    //    on a file that is shipped. Dependencies are not republished.
    for (const mapFile of listMapFiles(distRoot)) {
        const rel = path.relative(projectRoot, mapFile);
        let map;
        try {
            map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
        } catch (err) {
            fail(`${rel} is not valid JSON: ${err.message}`);
            continue;
        }
        if (map.version !== 3) {
            fail(`${rel} uses unsupported source map version ${map.version}`);
        }
        if (map.sourceRoot && isAbsoluteOrUrl(map.sourceRoot)) {
            fail(`${rel} has an absolute/URL sourceRoot: ${map.sourceRoot}`);
        }
        if (!Array.isArray(map.sources)) {
            fail(`${rel} has no sources array`);
            continue;
        }
        const seen = new Set();
        for (const source of map.sources) {
            if (seen.has(source)) {
                fail(`${rel} lists source ${source} more than once`);
            }
            seen.add(source);
            if (isAbsoluteOrUrl(source)) {
                fail(`${rel} leaks an absolute/URL source: ${source}`);
                continue;
            }
            const canonical = canonicalNameFromMapSource(mapFile, source);
            if (canonical === null) {
                fail(`${rel} source ${source} resolves outside the project`);
                continue;
            }
            if (canonical.startsWith('node_modules/')) {
                continue; // runtime dependencies are expected to be external
            }
            const target = path.resolve(path.dirname(mapFile), map.sourceRoot || '', source);
            // Project sources are relativized within dist/. The single-bin
            // bundle additionally maps through emitted .js entry points that
            // live at dist's root (e.g. ../stated.js); translate those onto
            // their shipped location inside dist/.
            const relativeToDist = path.relative(distRoot, target);
            let onDisk = target;
            if (relativeToDist.startsWith('..')) {
                const relativeToProject = path.relative(projectRoot, target);
                if (!relativeToProject.startsWith('..') && !path.isAbsolute(relativeToProject)) {
                    onDisk = path.join(distRoot, relativeToProject);
                }
            }
            if (path.relative(distRoot, onDisk).startsWith('..') || path.isAbsolute(path.relative(distRoot, onDisk))) {
                fail(`${rel} source ${source} resolves outside dist/`);
                continue;
            }
            if (!fs.existsSync(onDisk)) {
                fail(`${rel} points at ${source}, which is not included in the package`);
                continue;
            }
            const index = map.sources.indexOf(source);
            // TypeScript sources from src/ always carry sourcesContent; the
            // single-bin bundle also maps through the emitted .js files, which
            // need no embedded content.
            if (canonical.startsWith('src/') && canonical.endsWith('.ts')) {
                const content = map.sourcesContent && map.sourcesContent[index];
                if (typeof content !== 'string') {
                    fail(`${rel} ships no sourcesContent for ${source}`);
                } else if (content !== fs.readFileSync(onDisk, 'utf8')) {
                    fail(`${rel}: ${canonical} was replaced after the build (sourcesContent differs from ${path.relative(projectRoot, onDisk)})`);
                }
            }
        }
    }

    // 3. Every TypeScript source copied into dist/ must still be named by at
    //    least one map, so replacing a source cannot slip past silently.
    const tsSources = [];
    const collectTs = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                collectTs(full);
            } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
                tsSources.push(path.relative(distRoot, full).split(path.sep).join('/'));
            }
        }
    };
    collectTs(distRoot);
    const allMaps = listMapFiles(distRoot).map((f) => ({
        file: f,
        map: JSON.parse(fs.readFileSync(f, 'utf8')),
    }));
    for (const ts of tsSources) {
        // dist/src/x.ts is canonical src/x.ts; dist/stated.ts is stated.ts.
        const canonical = ts.startsWith('src/') ? ts : ts.replace(/^dist\//, '');
        const holder = allMaps.find(({ file, map }) =>
            map.sources.some((source) => canonicalNameFromMapSource(file, source) === canonical));
        if (!holder) {
            fail(`dist/${ts} is not referenced by any source map`);
        }
    }
}

if (errors.length > 0) {
    console.error('prepack verification failed:');
    for (const err of errors) {
        console.error(`  - ${err}`);
    }
    process.exit(1);
}
console.log('prepack verification passed: source maps are relative, resolvable and up to date');
