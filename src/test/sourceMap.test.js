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

// Regression tests for the source maps that ship in the npm package. These
// tests run against the built dist/ tree, so run `npm run build` first (the
// full `npm test` script does this; `npm run test-fast` assumes a build).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SourceMapConsumer } from 'source-map';
import { jest, expect, describe, test } from '@jest/globals';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const distRoot = path.join(projectRoot, 'dist');

const isAbsoluteOrUrl = (source) =>
    path.isAbsolute(source) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(source);

function listMapFiles(dir) {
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

function listCodeFiles(dir) {
    const result = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            result.push(...listCodeFiles(full));
        } else if (/\.(js|cjs|mjs|d\.ts)$/.test(entry.name)) {
            result.push(full);
        }
    }
    return result;
}

describe('published source maps', () => {
    const mapFiles = listMapFiles(distRoot);

    test('the build produces source maps', () => {
        expect(mapFiles.length).toBeGreaterThan(0);
    });

    test('no map contains absolute paths, file: URLs or other URL schemes', () => {
        const offenders = [];
        for (const mapFile of mapFiles) {
            const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
            for (const source of map.sources ?? []) {
                if (isAbsoluteOrUrl(source)) {
                    offenders.push(`${path.relative(projectRoot, mapFile)} -> ${source}`);
                }
            }
            if (map.sourceRoot && isAbsoluteOrUrl(map.sourceRoot)) {
                offenders.push(`${path.relative(projectRoot, mapFile)} sourceRoot=${map.sourceRoot}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    test('no code file carries an inline source map or an absolute sourceMappingURL', () => {
        const offenders = [];
        for (const file of listCodeFiles(distRoot)) {
            const text = fs.readFileSync(file, 'utf8');
            if (/sourceMappingURL=data:/.test(text)) {
                offenders.push(`${path.relative(projectRoot, file)} has an inline map`);
            }
            for (const match of text.matchAll(/\/\/[#@]\s*sourceMappingURL=(\S+)/g)) {
                if (isAbsoluteOrUrl(match[1])) {
                    offenders.push(`${path.relative(projectRoot, file)} -> ${match[1]}`);
                }
                if (!fs.existsSync(path.resolve(path.dirname(file), match[1]))) {
                    offenders.push(`${path.relative(projectRoot, file)} references missing ${match[1]}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    test('every TypeScript source from src/ is reachable through each map that names it', async () => {
        for (const mapFile of mapFiles) {
            const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
            const consumer = await new SourceMapConsumer(map);
            for (const source of consumer.sources) {
                if (!source.endsWith('.ts')) {
                    continue;
                }
                const target = path.resolve(path.dirname(mapFile), map.sourceRoot || '', source);
                if (!fs.existsSync(target)) {
                    throw new Error(
                        `${path.relative(projectRoot, mapFile)} -> ${source} must resolve to a shipped file`);
                }
            }
            consumer.destroy?.();
        }
    });

    test('TypeScript sources carry sourcesContent byte-identical to the shipped file', async () => {
        const mismatches = [];
        for (const mapFile of mapFiles) {
            const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
            const consumer = await new SourceMapConsumer(map);
            for (const source of consumer.sources) {
                if (!source.endsWith('.ts')) {
                    continue;
                }
                const target = path.resolve(path.dirname(mapFile), map.sourceRoot || '', source);
                const embedded = consumer.sourceContentFor(source);
                if (typeof embedded !== 'string' || embedded !== fs.readFileSync(target, 'utf8')) {
                    mismatches.push(`${path.relative(projectRoot, mapFile)} -> ${source}`);
                }
            }
            consumer.destroy?.();
        }
        expect(mismatches).toEqual([]);
    });

    test('the close()/setData() throw maps to TemplateProcessor.ts line 1084 in all three entries', async () => {
        const entries = [
            'dist/bundle.mjs.map',
            'dist/bundle-common-js.cjs.map',
            'dist/src/TemplateProcessor.js.map',
        ];
        for (const entryMap of entries) {
            const consumer = await new SourceMapConsumer(
                JSON.parse(fs.readFileSync(path.join(projectRoot, entryMap), 'utf8')));
            const tpSource = consumer.sources.find((s) => s.endsWith('TemplateProcessor.ts'));
            if (!tpSource) {
                throw new Error(`${entryMap} names TemplateProcessor.ts`);
            }
            // The map must carry a mapping for the TypeScript throw line used
            // by the "test close" Jest case, and it must round-trip back to a
            // TemplateProcessor.ts position.
            let throwMapping;
            consumer.eachMapping((mapping) => {
                if (mapping.source === tpSource && mapping.originalLine === 1084 && !throwMapping) {
                    throwMapping = mapping;
                }
            });
            expect(throwMapping).toBeDefined();
            const back = consumer.originalPositionFor({
                line: throwMapping.generatedLine,
                column: throwMapping.generatedColumn,
            });
            expect(back.source?.endsWith('TemplateProcessor.ts')).toBe(true);
            expect(back.line).toBe(1084);
            consumer.destroy?.();
        }
    });

    test('same-named sources in different directories stay distinguishable', async () => {
        const top = JSON.parse(fs.readFileSync(
            path.join(distRoot, 'src/TraversalState.js.map'), 'utf8'));
        const nested = JSON.parse(fs.readFileSync(
            path.join(distRoot, 'src/utils/TraversalState.js.map'), 'utf8'));
        const topTarget = path.resolve(distRoot, 'src', top.sourceRoot || '', top.sources[0]);
        const nestedTarget = path.resolve(distRoot, 'src/utils', nested.sourceRoot || '', nested.sources[0]);
        expect(fs.realpathSync(topTarget)).not.toBe(fs.realpathSync(nestedTarget));
        expect(fs.realpathSync(topTarget)).toBe(fs.realpathSync(path.join(distRoot, 'src/TraversalState.ts')));
        expect(fs.realpathSync(nestedTarget)).toBe(fs.realpathSync(path.join(distRoot, 'src/utils/TraversalState.ts')));
    });

    test('every shipped TypeScript source is named by at least one map', () => {
        const shipped = [];
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(full);
                } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
                    shipped.push(path.relative(distRoot, full).split(path.sep).join('/'));
                }
            }
        };
        walk(distRoot);
        const allSources = new Set();
        for (const mapFile of mapFiles) {
            const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
            for (const source of map.sources) {
                const absolute = path.resolve(path.dirname(mapFile), map.sourceRoot || '', source);
                allSources.add(path.relative(distRoot, absolute).split(path.sep).join('/'));
            }
        }
        const unreferenced = shipped.filter((s) => !allSources.has(s));
        expect(unreferenced).toEqual([]);
    });
});
