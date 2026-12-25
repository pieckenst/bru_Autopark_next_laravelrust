import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { build } from 'vite';
import { it, expect } from 'vite-plus/test';

const chrome =
    process.env.CHROME_BIN ||
    ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(
        (p) => existsSync(p) && (p !== '/usr/bin/chromium' || existsSync('/usr/lib/chromium/chromium')),
    );

it.skipIf(!chrome && !process.env.GITHUB_ACTIONS)(
    'проверяет смену версии и выбор платформ в Chrome',
    async () => {
        if (!chrome) throw Error('Укажи путь к Chrome в CHROME_BIN');
        const dir = await mkdtemp(join(tmpdir(), 'autopark-map-'));
        try {
            await build({
                configFile: false,
                publicDir: false,
                logLevel: 'error',
                plugins: [react(), tailwind()],
                define: { 'process.env.NODE_ENV': JSON.stringify('production') },
                build: {
                    outDir: dir,
                    lib: {
                        entry: 'tests/ui/map.browser.jsx',
                        name: 'MapChecks',
                        formats: ['iife'],
                        fileName: () => 'check.js',
                        cssFileName: 'check',
                    },
                },
            });
            const page = join(dir, 'index.html');
            await writeFile(
                page,
                '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="check.css"><body><main></main><script src="check.js"></script>',
            );
            const { stdout } = await promisify(execFile)(
                chrome,
                [
                    '--headless',
                    '--disable-gpu',
                    '--no-first-run',
                    '--disable-background-networking',
                    '--user-data-dir=' + join(dir, 'profile'),
                    '--window-size=1440,1000',
                    '--virtual-time-budget=12000',
                    '--dump-dom',
                    pathToFileURL(page).href,
                ],
                { timeout: 25000 },
            );
            expect(stdout).toContain('<output>map-ok</output>');
        } finally {
            await rm(dir, { recursive: true, force: true, maxRetries: 3 });
        }
    },
    45000,
);
