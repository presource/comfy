import * as path from 'path';
import { fileURLToPath } from 'url';

// SB 10 loads main.ts as ESM (file:// loader), so __dirname is unavailable —
// derive this config dir from the module URL instead.
const storybookDir = path.dirname(fileURLToPath(import.meta.url));

/** @type { import('@storybook/react-vite').StorybookConfig } */
const config = {
    // Storybook resolves story globs relative to this config directory (the same
    // base the monorepo root .storybook/main.ts relies on with its '../{...}'
    // prefix), so '../src/...' scopes discovery to THIS package's stories only —
    // no other workspace package is indexed when the standalone mirror builds.
    stories: ['../src/**/*.stories.@(js|jsx|ts|tsx)'],
    addons: ['@storybook/addon-links', '@storybook/addon-docs'],

    framework: {
        name: '@storybook/react-vite',
        options: {}
    },

    viteFinal: async (config) => {
        // Relative asset base ('./') so the static build works from any GitHub Pages
        // subpath (https://<user>.github.io/<repo>/) with no further config — same
        // approach as distribution/comfy-dashboard/vite.config.ts. There is no
        // --base-path CLI flag for `storybook build`, so this must come from config.
        // It also applies to the dev server, which Vite serves fine with a relative base.
        config.base = './';

        // Self-package alias: stories import the registry through relative paths
        // today, but any consumer-side story importing from the '@presource/comfy'
        // package name itself resolves via Yarn workspace hoisting in the monorepo.
        // In the standalone mirror the package root IS the repo root, so a plain
        // `npm install` has no self-link and that specifier would not resolve —
        // map it straight to this package's source barrel instead. Exact-name
        // match only: '@presource/core' is untouched.
        const existing = Array.isArray(config.resolve?.alias) ? {} : config.resolve?.alias;
        config.resolve = {
            ...config.resolve,
            alias: {
                ...existing,
                '@presource/comfy': path.resolve(storybookDir, '../src/index.ts')
            }
        };

        return config;
    }
};

export default config;
