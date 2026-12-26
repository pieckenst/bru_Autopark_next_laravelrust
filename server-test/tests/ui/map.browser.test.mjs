import { createRequire } from 'node:module';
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

// Some Windows Chromium distributions do not implement --dump-dom.
async function browserDom(executablePath, file) {
    const { chromium } = createRequire(import.meta.url)('playwright-core');
    const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
    try {
        const tab = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
        await tab.goto(pathToFileURL(file).href);
        await tab.waitForFunction(() => document.querySelectorAll('output').length === 5, undefined, {
            timeout: 35000,
        });
        return { stdout: await tab.content() };
    } finally {
        await browser.close();
    }
}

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
                oxc: { jsx: { development: false } },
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
            const fixture =
                '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="check.css"><body><main></main><script src="check.js"></script>';
            await writeFile(
                page,
                `<!doctype html><meta charset="utf-8"><body style="margin:0">
                <script>
                const widths = [1440, 900, 390, 360, 320];
                function next(){
                    const frame = document.createElement('iframe');
                    frame.width = widths.shift();
                    frame.height = 900;
                    frame.srcdoc = ${JSON.stringify(fixture).replaceAll('</script>', '<\\/script>')};
                    document.body.append(frame);
                    window.onmessage = event => {
                        if(event.source !== frame.contentWindow || event.data?.type !== 'map-result') return;
                        const result = document.createElement('output');
                        result.textContent = frame.width + ' ' + event.data.message;
                        frame.replaceWith(result);
                        if(widths.length) next();
                    };
                }
                next();
                </script>`,
            );
            const { stdout } =
                process.env.CHROME_PLAYWRIGHT === '1'
                    ? await browserDom(chrome, page)
                    : await promisify(execFile)(
                          chrome,
                          [
                              '--headless',
                              '--disable-gpu',
                              '--no-first-run',
                              '--disable-background-networking',
                              '--user-data-dir=' + join(dir, 'profile'),
                              '--window-size=1440,1000',
                              '--virtual-time-budget=22000',
                              '--dump-dom',
                              pathToFileURL(page).href,
                          ],
                          { timeout: 35000 },
                      );
            for (const width of [1440, 900, 390, 360, 320])
                expect(stdout).toContain('<output>' + width + ' map-ok</output>');
        } finally {
            await rm(dir, { recursive: true, force: true, maxRetries: 3 });
        }
    },
    55000,
);
