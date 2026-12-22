'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const BASE = process.env.GUILLOCHE_BASE_URL || 'http://127.0.0.1:8088';
const DIR = path.resolve(__dirname, '../var/evidence');
const PAGES = ['button', 'input', 'table', 'dialog', 'alert', 'rosette', 'seal'];

test('real Chromium renders design system in light/dark and desktop/mobile', { timeout: 180_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        const problems = [];
        for (const size of [
            { name: 'desktop', width: 1440, height: 900 },
            { name: 'mobile', width: 390, height: 844 },
        ]) {
            for (const theme of ['light', 'dark']) {
                const context = await browser.newContext({
                    viewport: { width: size.width, height: size.height },
                    colorScheme: theme,
                    reducedMotion: 'reduce',
                });
                const page = await context.newPage();
                await page.addInitScript((mode) => {
                    try { localStorage.setItem('guilloche-doc-theme', mode); } catch {}
                }, theme);
                const assetsWithErrors = [];
                page.on('response', (response) => {
                    if (response.status() >= 400 && /\/assets\//.test(response.url())) {
                        assetsWithErrors.push(response.status() + ' ' + response.url());
                    }
                });

                for (const recipe of PAGES) {
                    const response = await page.goto(BASE + '/components/' + recipe, { waitUntil: 'networkidle' });
                    assert.equal(response?.status(), 200, size.name + '/' + theme + '/' + recipe + ' must return HTTP 200');

                    const fonts = await page.evaluate(async () => {
                        await document.fonts.ready;
                        const declared = [...document.fonts].filter((font) => font.family === 'Geist');
                        return {
                            declared: declared.length,
                            loaded: declared.some((font) => font.status === 'loaded'),
                            used: getComputedStyle(document.body).fontFamily,
                            theme: document.documentElement.dataset.uiTheme,
                            scroll: document.documentElement.scrollWidth,
                            viewport: innerWidth,
                        };
                    });
                    assert.ok(fonts.declared > 0 && fonts.loaded, size.name + '/' + theme + '/' + recipe + ': Geist must load');
                    assert.match(fonts.used, /Geist/, recipe + ': expected sans-serif design system');
                    assert.equal(fonts.theme, theme, recipe + ': theme switch failed');
                    if (fonts.scroll > fonts.viewport + 2) {
                        problems.push(size.name + '/' + theme + '/' + recipe + ': horizontal overflow ' + fonts.scroll + ' > ' + fonts.viewport);
                    }
                    await page.screenshot({
                        path: path.join(DIR, recipe + '-' + size.name + '-' + theme + '.png'),
                        fullPage: true,
                        animations: 'disabled',
                    });
                }
                problems.push(...assetsWithErrors.map((error) => size.name + '/' + theme + ': ' + error));
                await context.close();
            }
        }
        assert.deepEqual(problems, [], 'Browser/network regressions detected');
    } finally {
        await browser.close();
    }
});

test('JavaScript-disabled Symfony output already contains unique rosette and human seal paths', { timeout: 90_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({
            javaScriptEnabled: false,
            colorScheme: 'dark',
            viewport: { width: 390, height: 844 },
        });
        const page = await context.newPage();
        const rosette = await page.goto(BASE + '/components/rosette');
        assert.equal(rosette?.status(), 200);
        const traces = await page.locator('.ds__planche .ui-rosette__main').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('d')));
        assert.equal(traces.length, 48);
        assert.equal(new Set(traces).size, 48, 'all 48 rosettes must differ without JS');
        assert.ok(traces.every((trace) => trace.length > 1000), 'initial HTML must contain full SVG contours');
        const progress = await page.locator('.ui-rosette__main[style]').evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute('style')));
        assert.ok(progress.some((style) => style.includes('stroke-dashoffset: 75')), '25% progress must be pre-rendered');

        const seal = await page.goto(BASE + '/components/seal');
        assert.equal(seal?.status(), 200);
        const signatures = await page.locator('.ui-seal__trace').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('d')));
        assert.ok(signatures.length >= 3 && signatures.every((trace) => trace.length > 1000),
            'all human seals need real server SVG without JS');
        assert.equal(await page.locator('.ui-seal[role="img"] svg[aria-hidden="true"]').count(), signatures.length);
        await context.close();
    } finally {
        await browser.close();
    }
});

test('reduced motion keeps long loading rosette still', { timeout: 45_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        await page.goto(BASE + '/components/rosette', { waitUntil: 'networkidle' });
        const name = await page.locator('.ui-rosette.is-loading .ui-rosette__main').evaluate(
            (node) => getComputedStyle(node).animationName,
        );
        assert.equal(name, 'none', 'prefers-reduced-motion must suppress loading animation');
    } finally {
        await browser.close();
    }
});


test('ConfirmDialog trigger remains centered and fully visible at both viewports', { timeout: 45_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const width of [390, 1440]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.goto(BASE + '/components/dialog', { waitUntil: 'networkidle' });
            const scene = page.locator('.ds__example-render').nth(1);
            const trigger = scene.locator('.ui-confirm-dialog__trigger');
            const [sceneBox, buttonBox] = await Promise.all([scene.boundingBox(), trigger.boundingBox()]);
            assert.ok(sceneBox && buttonBox, 'The confirmation trigger must render');
            assert.ok(buttonBox.x >= sceneBox.x && buttonBox.x + buttonBox.width <= sceneBox.x + sceneBox.width,
                'The destructive button must stay inside its example scene');
            const sceneCenter = sceneBox.x + sceneBox.width / 2;
            const buttonCenter = buttonBox.x + buttonBox.width / 2;
            assert.ok(Math.abs(sceneCenter - buttonCenter) <= 15,
                'The confirmation trigger must be centered at ' + width + 'px');
            await page.close();
        }
    } finally {
        await browser.close();
    }
});


test('real browser serializes Input, Select and Textarea without explicit name', { timeout: 45_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.goto(BASE + '/components/input', { waitUntil: 'networkidle' });
        await page.locator('#contract-title').fill('Mission Alpha');
        await page.locator('#contract-status').selectOption('done');
        await page.locator('#contract-note').fill('Validation réelle');
        const entries = await page.locator('form[data-form-contract]').evaluate(
            (form) => Object.fromEntries(new FormData(form).entries()),
        );
        assert.deepEqual(entries, {
            'contract-title': 'Mission Alpha',
            'contract-status': 'done',
            'contract-note': 'Validation réelle',
        });
    } finally {
        await browser.close();
    }
});

test('real Stimulus controllers open dialogs, confirm actions and operate listboxes', { timeout: 90_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));

        await page.goto(BASE + '/components/dialog', { waitUntil: 'networkidle' });
        await page.locator('.ui-dialog__trigger').first().click();
        assert.equal(await page.locator('dialog.ui-dialog').first().evaluate((dialog) => dialog.open), true,
            'Stimulus must actually open native dialog');
        await page.locator('.ui-dialog__close').first().click();
        assert.equal(await page.locator('dialog.ui-dialog').first().evaluate((dialog) => dialog.open), false);

        await page.evaluate(() => {
            window.__guillocheConfirmCount = 0;
            document.addEventListener('ui:confirm', () => window.__guillocheConfirmCount++);
        });
        await page.locator('.ui-confirm-dialog__trigger').first().click();
        assert.equal(await page.locator('dialog.ui-confirm-dialog').first().evaluate((dialog) => dialog.open), true);
        await page.locator('.ui-confirm-dialog__confirm').first().click();
        assert.equal(await page.evaluate(() => window.__guillocheConfirmCount), 1,
            'Confirmation must dispatch application action event exactly once');

        await page.goto(BASE + '/components/combobox', { waitUntil: 'networkidle' });
        const input = page.locator('.ui-combobox__input').first();
        await input.fill('Audit');
        assert.equal(await input.getAttribute('aria-expanded'), 'true');
        await page.locator('.ui-combobox__option:visible').first().click();
        assert.equal(await page.locator('.ui-combobox input[type=hidden]').first().inputValue(), '2');
        assert.equal(await input.getAttribute('aria-expanded'), 'false');

        await page.goto(BASE + '/components/command', { waitUntil: 'networkidle' });
        await page.locator('.ui-command__trigger').first().click();
        assert.equal(await page.locator('dialog.ui-command__dialog').first().evaluate((dialog) => dialog.open), true);
        await page.locator('.ui-command__input').first().fill('documents');
        assert.equal(await page.locator('.ui-command__item:visible').count(), 1);
        await page.keyboard.press('Escape');
        // Native <dialog> dispatches cancel/close in a subsequent browser task.
        await page.waitForFunction(() => !document.querySelector('dialog.ui-command__dialog')?.open, null, { timeout: 3000 });
        assert.equal(await page.locator('dialog.ui-command__dialog').first().evaluate((dialog) => dialog.open), false);

        assert.deepEqual(errors, [], 'No JavaScript exception during real component interactions');
    } finally {
        await browser.close();
    }
});


test('showroom and redesigned landing are responsive in both themes', { timeout: 150_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        for (const size of [
            { name: 'desktop', width: 1440, height: 900 },
            { name: 'mobile', width: 390, height: 844 },
        ]) {
            for (const theme of ['light', 'dark']) {
                const page = await browser.newPage({
                    viewport: { width: size.width, height: size.height },
                    reducedMotion: 'reduce',
                    colorScheme: theme,
                });
                await page.addInitScript((mode) => {
                    try { localStorage.setItem('guilloche-doc-theme', mode); } catch {}
                }, theme);
                for (const route of ['', '/showcase']) {
                    const response = await page.goto(BASE + route, { waitUntil: 'networkidle' });
                    assert.equal(response?.status(), 200);
                    const check = await page.evaluate(() => ({
                        scroll: document.documentElement.scrollWidth,
                        viewport: innerWidth,
                        heading: document.querySelector('h1')?.textContent,
                        tabCount: document.querySelectorAll('.studio [role="tab"]').length,
                    }));
                    assert.equal(check.tabCount, 3, 'the showroom must expose all three views');
                    assert.ok(check.heading, 'landing heading must be present');
                    assert.ok(check.scroll <= check.viewport + 2,
                        (route || '/') + ' ' + size.name + '/' + theme + ': horizontal overflow ' + check.scroll);
                    const name = route ? 'showroom' : 'landing';
                    await page.screenshot({ path: path.join(DIR, name + '-' + size.name + '-' + theme + '.png'),
                        fullPage: true, animations: 'disabled' });
                }
                await page.close();
            }
        }
    } finally {
        await browser.close();
    }
});

test('showroom keyboard tabs and form simulation work without sending data', { timeout: 75_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
        const errors = [];
        const requests = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('request', (req) => { if (req.method() !== 'GET') requests.push(req.url()); });
        await page.goto(BASE + '/showcase', { waitUntil: 'networkidle' });

        const overview = page.locator('#studio-tab-overview');
        const data = page.locator('#studio-tab-data');
        const form = page.locator('#studio-tab-form');
        assert.equal(await overview.getAttribute('aria-selected'), 'true');
        await overview.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await data.getAttribute('aria-selected'), 'true');
        assert.equal(await page.locator('#studio-panel-overview').isVisible(), false);
        assert.equal(await page.locator('#studio-panel-data .ui-table').isVisible(), true);

        await form.click();
        await page.locator('#studio-name').fill('Contrat Atlas');
        await page.locator('#studio-client').fill('Atlas');
        await page.locator('#studio-budget').fill('4500');
        await page.locator('[data-studio-form] button[type=submit]').click();
        assert.match(await page.locator('[data-studio-feedback]').textContent(), /Aucune donnée enregistrée/);
        assert.deepEqual(requests, [], 'the studio is a local demo, not a fake backend');

        await page.locator('[data-studio-refresh]').click();
        assert.equal(await overview.getAttribute('aria-selected'), 'true');
        await form.click();
        assert.equal(await page.locator('#studio-name').inputValue(), '');
        assert.deepEqual(errors, [], 'the showroom must not throw JavaScript exceptions');
    } finally {
        await browser.close();
    }
});


test('P0 core recipes preserve control geometry and hover/invalid states in both themes', { timeout: 180_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        const cases = [
            { name: 'desktop', width: 1440, height: 900 },
            { name: 'mobile', width: 390, height: 844 },
        ];
        const core = ['button', 'input', 'textarea', 'select', 'badge', 'card', 'table'];
        for (const size of cases) {
            for (const theme of ['light', 'dark']) {
                const page = await browser.newPage({
                    viewport: { width: size.width, height: size.height },
                    colorScheme: theme,
                    reducedMotion: 'reduce',
                });
                await page.addInitScript((mode) => {
                    try { localStorage.setItem('guilloche-doc-theme', mode); } catch {}
                }, theme);
                for (const name of core) {
                    const response = await page.goto(BASE + '/components/' + name, { waitUntil: 'networkidle' });
                    assert.equal(response?.status(), 200);
                    const horizontal = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
                    assert.ok(horizontal[0] <= horizontal[1] + 2, 'overflow: ' + name + '/' + size.name + '/' + theme + ' ' + horizontal);
                    await page.screenshot({
                        path: path.join(DIR, 'core-' + name + '-' + size.name + '-' + theme + '.png'),
                        fullPage: true,
                        animations: 'disabled',
                    });
                    if (name === 'button') {
                        const heights = await page.locator('.ds__example-render .ui-button').evaluateAll((els) =>
                            Object.fromEntries(['sm', 'md', 'lg'].map((token) => {
                                const el = els.find((e) => e.classList.contains('ui-button--' + token));
                                return [token, el ? getComputedStyle(el).height : null];
                            })),
                        );
                        assert.deepEqual(heights, { sm: '34px', md: '40px', lg: '44px' });
                        const first = page.locator('.ds__example-render .ui-button--primary:not(:disabled)').first();
                        const before = await first.evaluate((el) => getComputedStyle(el).backgroundColor);
                        await first.hover();
                        const after = await first.evaluate((el) => getComputedStyle(el).backgroundColor);
                        assert.notEqual(after, before, 'primary hover must be distinguishable');
                        assert.equal(await page.locator('.ds__example-render .ui-button:disabled').count() > 0, true);
                    }
                    if (name === 'input') {
                        assert.equal(await page.locator('#x-text').evaluate((e) => getComputedStyle(e).height), '40px');
                        assert.equal(await page.locator('#x-invalid').getAttribute('aria-invalid'), 'true');
                    }
                    if (name === 'textarea') {
                        const h = await page.locator('.ds__example-render .ui-textarea').first()
                            .evaluate((e) => parseFloat(getComputedStyle(e).height));
                        assert.ok(h >= 112, 'textarea must be tall enough');
                    }
                    if (name === 'select') {
                        const h = await page.locator('.ds__example-render .ui-select').first()
                            .evaluate((e) => getComputedStyle(e).height);
                        assert.equal(h, '40px');
                    }
                    if (name === 'card') {
                        const radius = await page.locator('.ds__example-render .ui-card').first()
                            .evaluate((e) => parseFloat(getComputedStyle(e).borderTopLeftRadius));
                        assert.ok(radius >= 13, 'card radius should align with surface tokens');
                    }
                    if (name === 'badge') {
                        const h = await page.locator('.ds__example-render .ui-badge').first()
                            .evaluate((e) => parseFloat(getComputedStyle(e).height));
                        assert.ok(h >= 23, 'badges need a legible touch target within a row');
                    }
                    if (name === 'table') {
                        const h = await page.locator('.ds__example-render .ui-table tbody tr').first()
                            .evaluate((e) => parseFloat(getComputedStyle(e).height));
                        assert.ok(h >= 46, 'table rows must retain readable spacing');
                        const serialCellWrap = await page.locator('.ui-table--serial-first tbody td:first-child').first()
                            .evaluate((el) => getComputedStyle(el).whiteSpace);
                        assert.equal(serialCellWrap, 'nowrap', 'serial numbers should not split on narrow screens');
                    }
                }
                await page.close();
            }
        }
    } finally {
        await browser.close();
    }
});


test('P0 interactive surfaces render and work in Chromium across themes and viewports', { timeout: 180_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        for (const size of [
            { name: 'desktop', width: 1440, height: 900 },
            { name: 'mobile', width: 390, height: 844 },
        ]) {
            for (const theme of ['light', 'dark']) {
                const page = await browser.newPage({
                    viewport: { width: size.width, height: size.height },
                    colorScheme: theme,
                    reducedMotion: 'reduce',
                });
                await page.addInitScript((mode) => {
                    try { localStorage.setItem('guilloche-doc-theme', mode); } catch {}
                }, theme);
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                for (const name of ['dialog', 'tabs', 'alert', 'dropdown-menu']) {
                    const response = await page.goto(BASE + '/components/' + name, { waitUntil: 'networkidle' });
                    assert.equal(response?.status(), 200, name + ' must render in Symfony');
                    const dims = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
                    assert.ok(dims[0] <= dims[1] + 2, name + ' overflows ' + size.name + '/' + theme);
                    await page.screenshot({
                        path: path.join(DIR, 'surface-' + name + '-' + size.name + '-' + theme + '.png'),
                        fullPage: true, animations: 'disabled',
                    });
                    if (name === 'dialog') {
                        const trigger = page.locator('.ui-dialog__trigger').first();
                        assert.equal(await trigger.evaluate((e) => getComputedStyle(e).height), '40px');
                        await trigger.click();
                        assert.equal(await page.locator('dialog.ui-dialog').first().evaluate((d) => d.open), true);
                        await page.screenshot({
                            path: path.join(DIR, 'surface-dialog-open-' + size.name + '-' + theme + '.png'),
                            animations: 'disabled',
                        });
                        await page.locator('.ui-dialog__close').first().click();
                        assert.equal(await page.locator('dialog.ui-dialog').first().evaluate((d) => d.open), false);
                    }
                    if (name === 'tabs') {
                        const current = page.locator('.ds__example-render .ui-tabs__tab[aria-current="page"]');
                        assert.equal(await current.count(), 1, 'navigation tabs must have one current link');
                        assert.equal(await current.evaluate((e) => getComputedStyle(e).minHeight), '40px');
                    }
                    if (name === 'alert') {
                        assert.ok(await page.locator('.ui-alert[role="status"]').count() >= 3);
                        assert.ok(await page.locator('.ui-alert[role="alert"]').count() >= 1);
                        assert.equal(await page.locator('.ui-alert').first().evaluate((e) => getComputedStyle(e).borderTopWidth), '1px');
                        assert.ok(await page.locator('.ui-alert .ui-button--secondary').count() >= 1, 'alert example must use a supported button variant');
                    }
                    if (name === 'dropdown-menu') {
                        const dropdown = page.locator('.ui-dropdown').first();
                        const trigger = dropdown.locator('summary.ui-dropdown__trigger');
                        assert.equal(await trigger.evaluate((e) => getComputedStyle(e).minHeight), '40px');
                        await trigger.click();
                        assert.equal(await dropdown.evaluate((e) => e.open), true);
                        assert.ok(await dropdown.locator('.ui-dropdown__item').count() > 0);
                        const popup = await dropdown.locator('.ui-dropdown__menu').boundingBox();
                        const preview = await page.locator('.ds__example-render').first().boundingBox();
                        assert.ok(popup && preview && popup.y + popup.height <= preview.y + preview.height + 2,
                            'open dropdown should not cover the Twig code below its preview');
                        await page.screenshot({
                            path: path.join(DIR, 'surface-dropdown-open-' + size.name + '-' + theme + '.png'),
                            animations: 'disabled',
                        });
                        await trigger.click();
                        assert.equal(await dropdown.evaluate((e) => e.open), false);
                    }
                }
                assert.deepEqual(errors, [], size.name + '/' + theme + ' should not throw JS errors');
                await page.close();
            }
        }
    } finally { await browser.close(); }
});


test('real server-rendered playground updates six Twig recipes with no overflow', { timeout: 180_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const vp of [
            { name: 'desktop', width: 1440, height: 900, theme: 'light' },
            { name: 'mobile', width: 390, height: 844, theme: 'dark' },
        ]) {
            const page = await browser.newPage({
                viewport: { width: vp.width, height: vp.height },
                colorScheme: vp.theme,
                reducedMotion: 'reduce',
            });
            const errors = [];
            page.on('pageerror', (err) => errors.push(err.message));
            await page.addInitScript((value) => localStorage.setItem('guilloche-doc-theme', value), vp.theme);

            for (const [recipe, select, option, expected, code] of [
                ['button', '#pg-variant', 'danger', '.ds__playground-preview .ui-button--danger', 'variant="danger"'],
                ['input', '#pg-type', 'email', '.ds__playground-preview input[type=email]', 'type="email"'],
                ['badge', '#pg-tone', 'warning', '.ds__playground-preview .ui-badge--warning', 'tone="warning"'],
            ]) {
                const response = await page.goto(BASE + '/components/' + recipe, { waitUntil: 'networkidle' });
                assert.equal(response?.status(), 200);
                await page.selectOption(select, option);
                await page.locator(expected).waitFor({ state: 'visible' });
                assert.ok((await page.locator('[data-playground-code]').textContent()).includes(code));
                assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= vp.width + 2);
            }
            for (const [recipe, textInput, updated, classSelector] of [
                ['card', '#pg-title', 'Nouvelle mission', '.ds__playground-preview .ui-card__title'],
                ['dialog', '#pg-title', 'Nouvelle mission', '.ds__playground-preview .ui-dialog__title'],
                ['table', '#pg-caption', 'Nouvelle mission', '.ds__playground-preview .ui-table__caption'],
            ]) {
                await page.goto(BASE + '/components/' + recipe, { waitUntil: 'networkidle' });
                await page.locator(textInput).fill(updated);
                await page.waitForFunction(([selector, value]) =>
                    document.querySelector(selector)?.textContent?.includes(value), [classSelector, updated]);
                assert.match(await page.locator('[data-playground-code]').textContent(), /Nouvelle mission/);
                assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= vp.width + 2);
            }
            await page.locator('[data-playground-viewport="mobile"]').click();
            assert.equal(await page.locator('[data-playground-preview]').getAttribute('class'),
                'ds__playground-preview is-compact');
            assert.deepEqual(errors, [], 'playground JavaScript errors: ' + vp.name);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({
                path: path.join(DIR, 'playground-' + vp.name + '-' + vp.theme + '.png'),
                fullPage: true, animations: 'disabled',
            });
            await page.close();
        }
    } finally { await browser.close(); }
});

test('playground stays useful without JavaScript and uses safe query parameters', { timeout: 75_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        await page.goto(BASE + '/components/button');
        await page.selectOption('#pg-variant', 'outline');
        await page.locator('[data-playground-form] [type=submit]').click();
        assert.match(page.url(), /p_variant=outline/);
        assert.equal(await page.locator('.ds__playground-preview .ui-button--outline').count(), 1);
        assert.match(await page.locator('[data-playground-code]').textContent(), /variant="outline"/);
        await context.close();
    } finally { await browser.close(); }
});


test('second-wave playgrounds are interactive, safe and render native forms', { timeout: 170_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const v of [
            { name: 'desktop-light', width: 1440, height: 900, scheme: 'light' },
            { name: 'mobile-dark', width: 390, height: 844, scheme: 'dark' },
        ]) {
            const page = await browser.newPage({
                viewport: { width: v.width, height: v.height },
                colorScheme: v.scheme,
                reducedMotion: 'reduce',
            });
            const errors = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.addInitScript((theme) => localStorage.setItem('guilloche-doc-theme', theme), v.scheme);

            const steps = [
                ['select', '#pg-value', 'done', '.ds__playground-preview select option[value="done"]:checked', 'value="done"'],
                ['alert', '#pg-type', 'error', '.ds__playground-preview .ui-alert--error', 'type="error"'],
            ];
            for (const [recipe, control, value, selector, code] of steps) {
                await page.goto(BASE + '/components/' + recipe, { waitUntil: 'networkidle' });
                await page.selectOption(control, value);
                await page.locator(selector).waitFor({ state: 'attached' });
                assert.ok((await page.locator('[data-playground-code]').textContent()).includes(code));
                assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= v.width + 2);
            }

            await page.goto(BASE + '/components/textarea', { waitUntil: 'networkidle' });
            await page.locator('#pg-rows').fill('6');
            await page.locator('.ds__playground-preview textarea[rows="6"]').waitFor({ state: 'attached' });
            assert.ok((await page.locator('[data-playground-code]').textContent()).includes(':rows="6"'));

            for (const recipe of ['checkbox', 'switch']) {
                await page.goto(BASE + '/components/' + recipe, { waitUntil: 'networkidle' });
                const checkbox = page.locator('#pg-checked');
                await checkbox.uncheck();
                await page.waitForFunction(() => {
                    const input = document.querySelector('.ds__playground-preview input[type=checkbox]');
                    return input && !input.checked;
                });
                assert.ok(!(await page.locator('[data-playground-code]').textContent()).includes(' checked'));
                assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= v.width + 2);
            }

            await page.goto(BASE + '/components/progress', { waitUntil: 'networkidle' });
            await page.locator('#pg-value').fill('85');
            await page.locator('.ds__playground-preview [role=progressbar][aria-valuenow="85"]').waitFor({ state: 'attached' });
            assert.ok((await page.locator('[data-playground-code]').textContent()).includes(':value="85"'));
            const exampleTrackWidth = await page.locator('.ds__example-render > .ui-progress .ui-progress__track').first()
                .evaluate((el) => el.getBoundingClientRect().width);
            assert.ok(exampleTrackWidth >= 140,
                'static Progress example must show a real track, not only a percentage');
            await page.locator('[data-playground-viewport=mobile]').click();
            assert.equal(await page.locator('[data-playground-viewport=mobile]').getAttribute('aria-pressed'), 'true');
            assert.deepEqual(errors, [], v.name + ': no JS errors');
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({
                path: path.join(DIR, 'playground-wave2-' + v.name + '.png'),
                fullPage: true, animations: 'disabled',
            });
            await page.close();
        }
    } finally { await browser.close(); }
});

test('numeric and checkbox playgrounds have SSR fallback when JavaScript is off', { timeout: 75_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        await page.goto(BASE + '/components/progress');
        await page.locator('#pg-value').fill('62');
        await page.locator('[data-playground-form] [type=submit]').click();
        assert.equal(await page.locator('[role=progressbar][aria-valuenow="62"]').count() >= 1, true);
        await page.goto(BASE + '/components/checkbox');
        await page.locator('#pg-checked').uncheck();
        await page.locator('[data-playground-form] [type=submit]').click();
        assert.equal(await page.locator('.ds__playground-preview input[type=checkbox]').isChecked(), false);
        await context.close();
    } finally { await browser.close(); }
});


test('playground navigation wave: real accordion, slider, route tabs and dropdown', { timeout: 180_000 }, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const v of [
            { name: 'desktop-light', width: 1440, height: 900, scheme: 'light' },
            { name: 'mobile-dark', width: 390, height: 844, scheme: 'dark' },
        ]) {
            const page = await browser.newPage({ viewport: { width: v.width, height: v.height },
                colorScheme: v.scheme, reducedMotion: 'reduce' });
            const errors = [];
            page.on('pageerror', err => errors.push(err.message));
            await page.addInitScript(theme => localStorage.setItem('guilloche-doc-theme', theme), v.scheme);

            await page.goto(BASE + '/components/accordion', { waitUntil: 'networkidle' });
            await page.locator('#pg-open').check();
            const accordion = page.locator('.ds__playground-preview details.ui-accordion');
            await page.waitForFunction(() => document.querySelector('.ds__playground-preview details.ui-accordion')?.open);
            await accordion.locator('summary').click();
            assert.equal(await accordion.evaluate(el => el.open), false, 'native summary should close');
            assert.ok((await page.locator('[data-playground-code]').textContent()).includes(' open'));

            await page.goto(BASE + '/components/slider', { waitUntil: 'networkidle' });
            await page.locator('#pg-value').fill('70');
            // Leaving the field refreshes the preview: do it now, not when the slider takes focus.
            await page.locator('#pg-value').blur();
            await page.locator('.ds__playground-preview input.ui-slider__input[value="70"]').waitFor({state:'attached'});
            await page.selectOption('#pg-step', '10');
            await page.locator('.ds__playground-preview input.ui-slider__input[step="10"]').waitFor({state:'attached'});
            const range = page.locator('.ds__playground-preview input.ui-slider__input');
            await range.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await range.inputValue(), '80', 'range keyboard respects 10-step');
            assert.ok((await page.locator('[data-playground-code]').textContent()).includes(':value="70"'));

            await page.goto(BASE + '/components/tabs', { waitUntil: 'networkidle' });
            await page.selectOption('#pg-current', 'settings');
            const selected = page.locator('.ds__playground-preview a[aria-current="page"]');
            await page.waitForFunction(() => document.querySelector('.ds__playground-preview a[aria-current="page"]')?.getAttribute('href') === '?section=settings');
            assert.equal(await selected.count(), 1);
            assert.ok((await page.locator('[data-playground-code]').textContent()).includes('current: true'));

            await page.goto(BASE + '/components/dropdown-menu', { waitUntil: 'networkidle' });
            await page.selectOption('#pg-preset', 'exports');
            await page.locator('.ds__playground-preview .ui-dropdown__item[href="?format=csv"]').waitFor({state:'attached'});
            const dropdown = page.locator('.ds__playground-preview details.ui-dropdown');
            await dropdown.locator('summary').click();
            assert.equal(await dropdown.evaluate(el => el.open), true);
            await dropdown.locator('summary').click();
            assert.equal(await dropdown.evaluate(el => el.open), false);
            assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= v.width+2);
            assert.deepEqual(errors, [], 'no JS errors: ' + v.name);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: path.join(DIR, 'playground-navigation-'+v.name+'.png'),
                fullPage: true, animations:'disabled' });
            await page.close();
        }
    } finally { await browser.close(); }
});

test('accordion and dropdown props apply without JavaScript', { timeout: 75_000 }, async () => {
    const browser = await chromium.launch({headless:true});
    try {
        const ctx = await browser.newContext({javaScriptEnabled:false, viewport:{width:390,height:844}});
        const page = await ctx.newPage();
        await page.goto(BASE+'/components/accordion');
        await page.locator('#pg-open').check();
        await page.locator('[data-playground-form] [type=submit]').click();
        assert.equal(await page.locator('.ds__playground-preview details.ui-accordion').evaluate(el=>el.open), true);
        await page.goto(BASE+'/components/dropdown-menu');
        await page.selectOption('#pg-preset','exports');
        await page.locator('[data-playground-form] [type=submit]').click();
        assert.equal(await page.locator('.ds__playground-preview .ui-dropdown__item[href="?format=csv"]').count(),1);
        await page.locator('.ds__playground-preview summary.ui-dropdown__trigger').click();
        assert.equal(await page.locator('.ds__playground-preview details.ui-dropdown').evaluate(el=>el.open),true);
        await ctx.close();
    } finally { await browser.close(); }
});

test('three business compositions render on desktop/mobile in both themes', { timeout: 170_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({headless: true});
    try {
        for (const viewport of [
            {name:'desktop',width:1440,height:900},
            {name:'mobile',width:390,height:844},
        ]) {
            for (const theme of ['light','dark']) {
                const page = await browser.newPage({
                    viewport:{width:viewport.width,height:viewport.height},
                    colorScheme:theme,reducedMotion:'reduce',
                });
                const errors=[], failedAssets=[];
                page.on('pageerror',e=>errors.push(e.message));
                page.on('response',response=>{
                    if(response.status()>=400 && /\/assets\//.test(response.url()))failedAssets.push(response.url());
                });
                await page.addInitScript(mode=>localStorage.setItem('guilloche-doc-theme',mode),theme);
                for (const slug of ['mission-dashboard','dossier-detail','mission-form']) {
                    const response=await page.goto(BASE+'/patterns/'+slug,{waitUntil:'networkidle'});
                    assert.equal(response?.status(),200,slug+' must return HTTP 200');
                    assert.equal(await page.locator('[data-gp-pattern-render] > section.gp').count(),1);
                    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
                    assert.ok(overflow<=2,slug+'/'+viewport.name+'/'+theme+' overflow '+overflow);
                    assert.ok(await page.locator('#gp-pattern-twig code').textContent());
                    assert.ok(await page.locator('#gp-pattern-css code').textContent());
                    await page.locator('[data-gp-preview-viewport="mobile"]').click();
                    assert.equal(await page.locator('[data-gp-preview-viewport="mobile"]').getAttribute('aria-pressed'),'true');
                    await page.locator('[data-gp-preview-viewport="desktop"]').click();
                    assert.equal(await page.locator('[data-gp-preview-viewport="desktop"]').getAttribute('aria-pressed'),'true');
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({
                        path:path.join(DIR,'composition-'+slug+'-'+viewport.name+'-'+theme+'.png'),
                        fullPage:true,
                        animations:'disabled',
                    });
                }
                assert.deepEqual(errors,[],'No JS exceptions: '+viewport.name+'/'+theme);
                assert.deepEqual(failedAssets,[],'No missing assets');
                await page.close();
            }
        }
    } finally {await browser.close();}
});

test('composition form validates without sending data and Twig copy works', {timeout:75000},async()=>{
    const browser=await chromium.launch({headless:true});
    try {
        const context=await browser.newContext({viewport:{width:1100,height:820}});
        await context.grantPermissions(['clipboard-read','clipboard-write']);
        const page=await context.newPage();
        const nonGet=[];
        page.on('request',req=>{if(req.method()!=='GET')nonGet.push(req.method()+' '+req.url());});
        await page.goto(BASE+'/patterns/mission-form',{waitUntil:'networkidle'});
        const button=page.locator('[data-gp-check]');
        await page.waitForFunction(()=>document.querySelector('[data-gp-check]')?.disabled===false);
        await button.click();
        assert.match(await page.locator('[data-gp-status]').textContent(),/Complétez/);
        await page.locator('#gp-title').fill('Audit pilote');
        await page.locator('#gp-client').selectOption('atlas');
        await button.click();
        assert.match(await page.locator('[data-gp-status]').textContent(),/Aucun enregistrement/);
        assert.deepEqual(nonGet,[],'the demo must never submit data');
        await page.locator('button[data-gp-copy="gp-pattern-twig"]').click();
        await page.waitForFunction(() =>
            document.querySelector('[data-gp-copy-status]')?.textContent?.trim().length > 0);
        assert.match(await page.locator('[data-gp-copy-status]').first().textContent(),/Copié/);
        const copied=await page.evaluate(()=>navigator.clipboard.readText());
        assert.match(copied,/twig:ui:FormSection/);
        await context.close();
    } finally {await browser.close();}
});

test('compositions remain readable in SSR with JavaScript disabled', {timeout:75000},async()=>{
    const browser=await chromium.launch({headless:true});
    try {
        const context=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
        const page=await context.newPage();
        for(const slug of ['mission-dashboard','dossier-detail','mission-form']) {
            const response=await page.goto(BASE+'/patterns/'+slug);
            assert.equal(response?.status(),200);
            assert.equal(await page.locator('[data-gp-pattern-render] > .gp').count(),1);
        }
        assert.equal(await page.locator('[data-gp-check]').isDisabled(),true);
        assert.equal(await page.locator('noscript').count()>=1,true);
        assert.equal(await page.locator('#gp-pattern-twig code').count(),1);
        await context.close();
    } finally {await browser.close();}
});

test('P0 foundations board: 12 distributed Twig recipes across themes and viewports', { timeout: 140_000 }, async () => {
    mkdirSync(DIR, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        for (const vp of [{name:'desktop',width:1440,height:900},{name:'mobile',width:390,height:844}]) {
            for (const theme of ['light','dark']) {
                const page=await browser.newPage({
                    viewport:{width:vp.width,height:vp.height}, colorScheme:theme, reducedMotion:'reduce',
                });
                await page.addInitScript(mode=>localStorage.setItem('guilloche-doc-theme',mode),theme);
                const errors=[];page.on('pageerror',e=>errors.push(e.message));
                const response=await page.goto(BASE+'/foundations',{waitUntil:'networkidle'});
                assert.equal(response?.status(),200);
                const sections=await page.locator('.fv__grid > .fv__panel').count();
                assert.equal(sections,12,'one real Twig rendering per foundation');
                const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
                assert.ok(overflow<=2,'foundations have no document-level horizontal overflow: '+vp.name+'/'+theme);
                assert.equal(await page.locator('#fv-input .ui-input[aria-invalid=true]').count(),1);
                assert.equal(await page.locator('#fv-textarea .ui-textarea:disabled').count(),1);
                assert.equal(await page.locator('#fv-select .ui-select:disabled').count(),1);
                assert.equal(await page.locator('#fv-button .ui-button:disabled').count(),2);
                assert.equal(await page.locator('#fv-card .ui-card').count(),1);
                assert.equal(await page.locator('#fv-badge .ui-badge').count(),5);
                assert.equal(await page.locator('#fv-table .ui-table tbody tr').count(),3);
                assert.equal(await page.locator('#fv-alert .ui-alert').count(),4);
                assert.equal(await page.locator('#fv-tabs a[aria-current=page]').count(),1);
                const input=page.locator('#fv-field');
                await input.focus();
                assert.equal(await input.evaluate(el=>getComputedStyle(el).height),'40px');
                const color=await input.evaluate(el=>getComputedStyle(el).borderColor);
                const invalidColor=await page.locator('#fv-field-invalid').evaluate(el=>getComputedStyle(el).borderColor);
                assert.notEqual(color,invalidColor,'invalid input gets a distinct border');
                const table=page.locator('#fv-table .ui-table-wrapper');
                assert.equal(await table.getAttribute('tabindex'),'0');
                assert.equal(await table.getAttribute('role'),'region');
                assert.ok(await table.getAttribute('aria-label'));
                if(vp.width===390) {
                    const metrics=await table.evaluate(el=>({scroll:el.scrollWidth,client:el.clientWidth}));
                    assert.ok(metrics.scroll>metrics.client,'table must be horizontally scrollable');
                    await table.focus();
                    await page.keyboard.press('ArrowRight');
                    await page.waitForFunction(()=>document.querySelector('#fv-table .ui-table-wrapper').scrollLeft>0);
                    assert.equal(await page.locator('.fv__table-hint').isVisible(),true);
                    // Verify scrolling, then reset before screenshots so the first
                    // reference and the table caption stay visible in visual evidence.
                    await table.evaluate(el=>{
                        el.style.scrollBehavior='auto';
                        el.scrollTo({left:0,behavior:'instant'});
                    });
                    await page.waitForTimeout(180);
                    await table.evaluate(el=>{el.scrollLeft=0;});
                    const aligned=await table.evaluate(el=>{
                        const caption=el.querySelector('.ui-table__caption');
                        return Math.abs(el.scrollLeft)<1
                            && caption.getBoundingClientRect().left >= el.getBoundingClientRect().left-2;
                    });
                    assert.ok(aligned,'the first column and caption must be visible in screenshots');
                }
                await page.locator('#fv-dropdown-menu summary').click();
                assert.equal(await page.locator('#fv-dropdown-menu details.ui-dropdown').evaluate(el=>el.open),true);
                await page.locator('#fv-dropdown-menu summary').click();
                await page.locator('#fv-dialog .ui-dialog__trigger').click();
                assert.equal(await page.locator('#fv-dialog dialog.ui-dialog').evaluate(el=>el.open),true);
                await page.keyboard.press('Escape');
                assert.equal(await page.locator('#fv-dialog dialog.ui-dialog').evaluate(el=>el.open),false);
                assert.deepEqual(errors,[],'no JS errors');
                await page.evaluate(()=>window.scrollTo(0,0));
                await page.screenshot({
                    path:path.join(DIR,'foundations-board-'+vp.name+'-'+theme+'.png'),
                    fullPage:true,animations:'disabled',
                });
                for(const id of ['button','input','table','alert']) {
                    await page.locator('#fv-'+id).screenshot({
                        path:path.join(DIR,'foundations-'+id+'-'+vp.name+'-'+theme+'.png'),animations:'disabled',
                    });
                }
                await page.close();
            }
        }
    } finally {await browser.close();}
});

test('P0 foundations board works without JavaScript', {timeout:45000}, async()=>{
    const browser=await chromium.launch({headless:true});
    try {
        const ctx=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
        const page=await ctx.newPage();
        const response=await page.goto(BASE+'/foundations');
        assert.equal(response?.status(),200);
        assert.equal(await page.locator('.fv__panel').count(),12);
        const menu=page.locator('#fv-dropdown-menu details');
        await menu.locator('summary').click();
        assert.equal(await menu.evaluate(e=>e.open),true);
        const table=page.locator('#fv-table .ui-table-wrapper');
        await table.focus();
        await page.keyboard.press('ArrowRight');
        // page.waitForFunction cannot run in a JavaScript-disabled context.
        // Playwright's CDP evaluation can still inspect the native scroll offset.
        await page.waitForTimeout(250);
        const offset = await table.evaluate(el => el.scrollLeft);
        assert.ok(offset > 0, 'native keyboard scroll must work without page JavaScript');
        await ctx.close();
    } finally {await browser.close();}
});
