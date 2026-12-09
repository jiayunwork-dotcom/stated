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

// Shared webpack source-naming policy. Source names must be relative to the
// project root (e.g. src/TemplateProcessor.ts) so two clean checkouts of the
// same tree produce identical map source names regardless of where the tree
// lives on the build machine. Absolute paths and URL schemes are forbidden;
// scripts/fix-source-maps.mjs enforces that again on the generated maps.

import path from 'path';
import { fileURLToPath } from 'url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function devtoolModuleFilenameTemplate(info) {
    if (typeof info.absoluteResourcePath === 'string' && info.absoluteResourcePath) {
        const base = typeof info.context === 'string' && info.context ? info.context : projectRoot;
        const relative = path.relative(base, info.absoluteResourcePath);
        if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
            return relative.split(path.sep).join('/');
        }
    }
    // Webpack runtime modules, externals and synthetic namespace objects have
    // no on-disk resource. Keep their descriptive names; the map fixer drops
    // any mapping that cannot resolve to a shipped file.
    return info.namespace ? `${info.namespace}/${info.path || info.identifier}` : (info.path || info.identifier);
}
