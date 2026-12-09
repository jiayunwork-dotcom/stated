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

// Shared helpers for making the source maps shipped in the npm package
// location independent. Every source reference inside a published map must
// resolve, from the extracted package, to a file that is actually shipped,
// and no map may carry the absolute path of the build machine or a
// `file:` URL (including data: URL inline maps).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SourceMapConsumer, SourceMapGenerator } from 'source-map';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = path.join(projectRoot, 'dist');
const srcRoot = path.join(projectRoot, 'src');

/** Recursively collect every *.map file beneath a directory. */
export function listMapFiles(dir) {
    const result = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            result.push(...listMapFiles(full));
        } else if (entry.name.endsWith('.map')) {
            result.push(full);
        }
    }
    return result;
}

const isAbsoluteOrUrl = (source) => path.isAbsolute(source) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(source);

let shippedTypeScriptIndex;

/** Index of the .ts files copied into dist/src/, keyed by basename. */
function buildShippedTypeScriptIndex() {
    if (shippedTypeScriptIndex) {
        return shippedTypeScriptIndex;
    }
    shippedTypeScriptIndex = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
                shippedTypeScriptIndex.push(path.relative(distRoot, full).split(path.sep).join('/'));
            }
        }
    };
    if (fs.existsSync(path.join(distRoot, 'src'))) {
        walk(path.join(distRoot, 'src'));
    }
    return shippedTypeScriptIndex;
}

/**
 * Turn any source reference found in a generated map into a path that is:
 *  - canonical relative to the project root (e.g. src/TemplateProcessor.ts,
 *    src/utils/TraversalState.ts, node_modules/jsonata/jsonata.js), so the
 *    same name is produced regardless of the checkout location, and files
 *    sharing a basename keep distinct names;
 *  - free of build-machine absolute paths and URL schemes.
 *
 * Returns null for synthetic webpack modules that have no on-disk source.
 */
export function canonicalSource(source, mapFile) {
    if (source.startsWith('webpack/') || source.startsWith('external ') || source.includes('|')) {
        return null; // webpack runtime / namespace / externals have no file
    }
    let absolute;
    if (isAbsoluteOrUrl(source)) {
        if (/^file:\/\//.test(source)) {
            absolute = fileURLToPath(source);
        } else {
            return null; // data: and other URL schemes can never name a shipped file
        }
    } else {
        // Relative references (both raw tsc/webpack output and maps already
        // normalized by this tool) resolve against the map's own directory.
        absolute = path.resolve(path.dirname(mapFile), source);
    }
    const relativeToDist = path.relative(distRoot, absolute);
    const withinDist = !relativeToDist.startsWith('..') && !path.isAbsolute(relativeToDist);
    // A source resolving to a real file inside dist/ is already canonical.
    if (withinDist && fs.existsSync(absolute)) {
        return relativeToDist.split(path.sep).join('/');
    }
    const relativeToProject = path.relative(projectRoot, absolute);
    const insideProject = !relativeToProject.startsWith('..') && !path.isAbsolute(relativeToProject);
    if (insideProject) {
        // A project source the build copies into dist/ (src/**, stated.ts).
        const distCopy = path.join(distRoot, relativeToProject);
        if (fs.existsSync(distCopy)) {
            return relativeToProject.split(path.sep).join('/');
        }
        // Externalized or bundled dependency: it is not republished.
        if (absolute.includes(`${path.sep}node_modules${path.sep}`)) {
            const nmIndex = absolute.lastIndexOf(`${path.sep}node_modules${path.sep}`);
            return absolute.slice(nmIndex + 1).split(path.sep).join('/');
        }
    }
    if (!insideProject && absolute.includes(`${path.sep}node_modules${path.sep}`)) {
        const nmIndex = absolute.lastIndexOf(`${path.sep}node_modules${path.sep}`);
        return absolute.slice(nmIndex + 1).split(path.sep).join('/');
    }
    {
        // The reference does not resolve to a real project file. This happens
        // for checkouts nested under a directory named "src", where webpack
        // emits names like "stated-js/../JsonPointer.ts". Recover the canonical
        // name from the identical source shipped under dist/: full path-suffix
        // first (so same-named files stay distinct), then a unique basename.
        const stripped = relativeToProject.replace(/^(\.\.[/\\])+/, '').split(path.sep).join('/');
        const direct = path.join(distRoot, stripped);
        if (fs.existsSync(direct)) {
            return stripped;
        }
        const index = buildShippedTypeScriptIndex();
        const basename = path.posix.basename(stripped);
        if (stripped.includes('/')) {
            const suffixMatches = index.filter((candidate) => candidate.endsWith(`/${stripped}`) || candidate === stripped);
            if (suffixMatches.length === 1) {
                return suffixMatches[0];
            }
        }
        const basenameMatches = index.filter((candidate) => path.posix.basename(candidate) === basename);
        if (basenameMatches.length === 1) {
            return basenameMatches[0];
        }
        if (basenameMatches.length > 1) {
            // Ambiguous basename (e.g. two TraversalState.ts files): the raw
            // webpack identifier still carries its own directory structure
            // (e.g. "stated-js/../TraversalState.ts" vs
            // "../../../src/utils/TraversalState.ts"), so use it to decide.
            const normalizedRaw = source.split(path.sep).join('/');
            const rawSuffix = normalizedRaw.replace(/^.*?src\//, '');
            const rawMatches = basenameMatches.filter((candidate) => candidate === `src/${rawSuffix}`
                || normalizedRaw.endsWith(candidate)
                || normalizedRaw.endsWith(candidate.replace(/^src\//, '')));
            if (rawMatches.length === 1) {
                return rawMatches[0];
            }
        }
        return null;
    }
}

/** Where a canonical project-relative source lives inside the published tree. */
export function packagedSourcePath(canonical) {
    if (canonical.startsWith('src/')) {
        // TypeScript sources are copied next to the compiled output.
        return path.join(distRoot, canonical);
    }
    if (canonical === 'stated.ts') {
        return path.join(distRoot, 'stated.ts');
    }
    return path.join(projectRoot, canonical);
}

/**
 * Rewrite one source map so that:
 *  - every source name is canonical (project-root relative) and deterministic
 *    across checkouts;
 *  - every TypeScript source from src/ carries sourcesContent byte-identical
 *    to the file shipped in the package;
 *  - sourcesContent for files not shipped (node_modules, webpack runtime) is
 *    dropped;
 *  - sourceRoot resolves each canonical name to a shipped file without any
 *    absolute path or URL.
 *
 * The mappings themselves are regenerated through the source-map library,
 * which preserves the generated/original positions while rebinding names.
 */
export async function normalizeMap(mapFile) {
    const raw = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    const consumer = await new SourceMapConsumer(raw);
    const generator = new SourceMapGenerator();
    const canonicalByName = new Map();

    // Each emitted source is expressed relative to the directory containing
    // the map, so the map works from any install location and no sourceRoot
    // is needed. Canonical project-root-relative names are kept in a parallel
    // array to drive sourcesContent and downstream verification determinism.
    const mapDir = path.dirname(mapFile);
    const sourceIndexByCanonical = new Map();

    consumer.eachMapping((mapping) => {
        if (mapping.originalLine == null || mapping.source == null) {
            return;
        }
        const canonical = canonicalSource(mapping.source, mapFile);
        if (canonical === null) {
            return;
        }
        canonicalByName.set(canonical, mapping.source);
        // Emitted source location inside the published tree. Project sources
        // ship under dist/, so the map-relative path always traverses within
        // dist/ and never points above the package root.
        let shippedAbsolute = packagedSourcePath(canonical);
        if (!fs.existsSync(shippedAbsolute)) {
            // Raw webpack/tsc maps may still reference a build-tree file that
            // has an identical shipped copy under dist/ (e.g. ../src/x.ts
            // produced when the checkout itself sits under a directory named
            // src): prefer the packaged location whenever it exists.
            const distCandidate = path.join(distRoot, canonical);
            if (fs.existsSync(distCandidate)) {
                shippedAbsolute = distCandidate;
            }
        }
        const relativeToMap = path.relative(mapDir, shippedAbsolute).split(path.sep).join('/');
        if (!sourceIndexByCanonical.has(canonical)) {
            sourceIndexByCanonical.set(canonical, relativeToMap);
        }
        generator.addMapping({
            generated: { line: mapping.generatedLine, column: mapping.generatedColumn },
            original: { line: mapping.originalLine, column: mapping.originalColumn },
            source: relativeToMap,
            name: mapping.name || undefined,
        });
    });

    for (const canonical of canonicalByName.keys()) {
        const onDisk = fs.existsSync(packagedSourcePath(canonical))
            ? packagedSourcePath(canonical)
            : path.join(distRoot, canonical);
        if (canonical.startsWith('src/') || canonical === 'stated.ts') {
            if (!fs.existsSync(onDisk)) {
                throw new Error(`Map ${path.relative(projectRoot, mapFile)} references ${canonical}, which is not shipped in dist/`);
            }
            generator.setSourceContent(sourceIndexByCanonical.get(canonical), fs.readFileSync(onDisk, 'utf8'));
        } else if (fs.existsSync(onDisk)) {
            // Dependencies are not republished; do not bloat the maps with them.
            continue;
        }
    }

    const out = generator.toJSON();
    out.sourceRoot = '';
    if (raw.file) {
        out.file = raw.file;
    }
    consumer.destroy?.();
    fs.writeFileSync(mapFile, JSON.stringify(out));
    return out;
}

/** All .ts sources from src/ plus the root entry that the build copies into dist. */
export function listShippedTypeScriptSources() {
    const result = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'test' || entry.name === 'node_modules') {
                continue;
            }
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
                result.push(path.relative(projectRoot, full).split(path.sep).join('/'));
            }
        }
    };
    walk(srcRoot);
    if (fs.existsSync(path.join(projectRoot, 'stated.ts'))) {
        result.push('stated.ts');
    }
    return result;
}

export { projectRoot, distRoot, srcRoot, isAbsoluteOrUrl };

/**
 * Canonical project-root-relative name for a source as listed in a map.
 * Sources are stored relative to their map directory within dist/; this
 * undoes that relativization so two checkouts (or different map locations)
 * can be compared on one stable name such as src/TemplateProcessor.ts.
 */
export function canonicalNameFromMapSource(mapFile, source) {
    if (isAbsoluteOrUrl(source)) {
        return null;
    }
    const absolute = path.resolve(path.dirname(mapFile), source);
    const relativeToDist = path.relative(distRoot, absolute).split(path.sep).join('/');
    if (!relativeToDist.startsWith('..') && !path.isAbsolute(relativeToDist)) {
        return relativeToDist;
    }
    // Outside dist/: project-level sources (node_modules, root stated.ts).
    const relativeToProject = path.relative(projectRoot, absolute).split(path.sep).join('/');
    if (relativeToProject.startsWith('..') || path.isAbsolute(relativeToProject)) {
        return null;
    }
    return relativeToProject;
}
