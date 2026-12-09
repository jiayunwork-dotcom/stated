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

// End-to-end release-chain regression. Builds, packs, extracts the tarball
// into a throwaway directory, installs the result like a downstream consumer
// and verifies that all three supported entry points report the close()/
// setData() error against the TemplateProcessor.ts file shipped inside the
// package, at the true TypeScript line/column. Also proves that tampering
// with a packaged source makes `npm pack` fail without producing a tarball.
//
// Run with: npm run test:release

import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const tgzName = `${packageJson.name}-${packageJson.version}.tgz`;

const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'stated-release-'));
const extractDir = path.join(workdir, 'extracted');
const consumerDir = path.join(workdir, 'consumer');
fs.mkdirSync(extractDir, { recursive: true });
fs.mkdirSync(consumerDir, { recursive: true });

const run = (cmd, args, cwd, options = {}) => {
    const result = spawnSync(cmd, args, {
        cwd,
        stdio: options.stdio ?? 'inherit',
        env: { ...process.env, ...options.env },
        encoding: 'utf8',
    });
    if (result.status !== 0) {
        throw new Error(`${cmd} ${args.join(' ')} failed in ${cwd} with status ${result.status}`);
    }
    return result;
};

const assert = (condition, message) => {
    if (!condition) {
        throw new Error(message);
    }
};

try {
    // 1. Clean build through the same pipeline npm publish uses.
    run('npm', ['run', 'clean'], projectRoot);
    run('npm', ['run', 'build'], projectRoot);
    run('node', ['scripts/verify-package-maps.mjs'], projectRoot);

    // 2. Pack (prepack gate runs again) and extract into an unrelated location.
    for (const entry of fs.readdirSync(projectRoot)) {
        if (entry.endsWith('.tgz')) {
            fs.rmSync(path.join(projectRoot, entry));
        }
    }
    run('npm', ['pack'], projectRoot);
    const tgzPath = path.join(projectRoot, tgzName);
    assert(fs.existsSync(tgzPath), `${tgzName} was not produced`);
    run('tar', ['-xzf', tgzPath, '-C', extractDir]);
    const packageDir = path.join(extractDir, 'package');

    // 3. The extracted tree itself must contain no absolute/URL source names.
    const walk = (dir) => {
        const found = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                found.push(...walk(full));
            } else if (entry.name.endsWith('.map')) {
                found.push(full);
            }
        }
        return found;
    };
    const isAbsoluteOrUrl = (s) => path.isAbsolute(s) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
    for (const mapFile of walk(path.join(packageDir, 'dist'))) {
        const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
        for (const source of map.sources ?? []) {
            assert(!isAbsoluteOrUrl(source), `${mapFile} leaks ${source}`);
        }
        assert(!(map.sourceRoot && isAbsoluteOrUrl(map.sourceRoot)),
            `${mapFile} has an absolute sourceRoot`);
    }

    // 4. Install like a downstream consumer with normal runtime dependencies.
    fs.writeFileSync(path.join(consumerDir, 'package.json'), JSON.stringify({
        name: 'stated-release-consumer',
        version: '1.0.0',
        private: true,
        type: 'module',
    }));
    run('npm', ['install', '--no-audit', '--no-fund', tgzPath], consumerDir);
    const installed = path.join(consumerDir, 'node_modules', packageJson.name);
    const shippedTs = path.join(installed, 'dist', 'src', 'TemplateProcessor.ts');
    assert(fs.existsSync(shippedTs), 'shipped TemplateProcessor.ts missing');
    const throwLine = fs.readFileSync(shippedTs, 'utf8').split('\n')[1083];
    assert(throwLine.includes('Attempt to setData on a closed TemplateProcessor'),
        `line 1084 is not the close() throw: ${throwLine}`);

    const cases = [
        {
            name: 'import (ESM bundle)',
            file: 'esm-case.mjs',
            body: `
const mod = await import('stated-js');
const TemplateProcessor = mod.default;
const tp = new TemplateProcessor({ a: 'whatever' });
await tp.initialize();
await tp.close();
try {
  await tp.setData('/this/should/fail/because/template/closed', 42);
  process.exit(2);
} catch (err) {
  console.log(err.stack.split('\\n').slice(0, 4).join('\\n'));
  await tp.close();
}
`,
        },
        {
            name: 'require (CommonJS bundle)',
            file: 'cjs-case.cjs',
            body: `
const mod = require('stated-js');
const TemplateProcessor = mod.default;
(async () => {
  const tp = new TemplateProcessor({ a: 'whatever' });
  await tp.initialize();
  await tp.close();
  try {
    await tp.setData('/this/should/fail/because/template/closed', 42);
    process.exit(2);
  } catch (err) {
    console.log(err.stack.split('\\n').slice(0, 4).join('\\n'));
    await tp.close();
  }
})();
`,
        },
        {
            name: 'direct dist/src/TemplateProcessor.js subpath',
            file: 'direct-case.mjs',
            body: `
const mod = await import('stated-js/dist/src/TemplateProcessor.js');
const TemplateProcessor = mod.default;
const tp = new TemplateProcessor({ a: 'whatever' });
await tp.initialize();
await tp.close();
try {
  await tp.setData('/this/should/fail/because/template/closed', 42);
  process.exit(2);
} catch (err) {
  console.log(err.stack.split('\\n').slice(0, 4).join('\\n'));
  await tp.close();
}
`,
        },
    ];

    const expectedFrame = `dist${path.sep}src${path.sep}TemplateProcessor.ts:1084:19`;
    for (const testCase of cases) {
        const caseFile = path.join(consumerDir, testCase.file);
        fs.writeFileSync(caseFile, testCase.body);
        const result = spawnSync(process.execPath, ['--enable-source-maps', caseFile], {
            cwd: consumerDir,
            encoding: 'utf8',
        });
        const output = `${result.stdout}${result.stderr}`;
        assert(result.status === 0, `${testCase.name} exited ${result.status}:\n${output}`);
        assert(output.includes(expectedFrame),
            `${testCase.name} did not map to ${expectedFrame}:\n${output}`);
        assert(output.includes(path.join('stated-js', 'dist', 'src', 'TemplateProcessor.ts')),
            `${testCase.name} did not name the shipped file:\n${output}`);
        console.log(`ok - ${testCase.name} -> ${expectedFrame}`);
    }

    // 5. Tampering with a packaged source must make npm pack fail and must
    //    not leave a tarball behind.
    const victim = path.join(projectRoot, 'dist', 'src', 'JsonPointer.ts');
    const original = fs.readFileSync(victim);
    fs.appendFileSync(victim, '\n// post-build tamper\n');
    const prePack = fs.readdirSync(projectRoot).filter((f) => f.endsWith('.tgz'));
    const tampered = spawnSync('npm', ['pack'], { cwd: projectRoot, encoding: 'utf8' });
    fs.writeFileSync(victim, original);
    assert(tampered.status !== 0, 'npm pack succeeded despite source tampering');
    const postPack = fs.readdirSync(projectRoot).filter((f) => f.endsWith('.tgz'));
    assert(JSON.stringify(prePack) === JSON.stringify(postPack),
        'npm pack produced a tarball despite verification failure');
    assert(`${tampered.stdout}${tampered.stderr}`.includes('JsonPointer.ts'),
        'tamper failure did not name the offending file');
    console.log('ok - tampered source makes npm pack fail without a tarball');

    console.log(`\ntest:release passed (workdir: ${workdir})`);
} finally {
    fs.rmSync(workdir, { recursive: true, force: true });
}
