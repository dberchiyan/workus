import { type ConsoleMessage } from '@playwright/test';

import { LANDING } from '../../../landing/src/content/landing.ts';
import { DEMO, SITE } from '../../../landing/src/content/site.ts';
import { LandingPage, productionCsp } from '../../pages/landing-page.ts';
import { expect, test } from '../../support/fixtures.ts';

const LONG_DASH = '—';
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const FULLY_SHOWN = 0.99;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CALLS_TO_ACTION: { name: string; href: string }[] = [
    { name: LANDING.hero.primary, href: '#demo' },
    { name: LANDING.hero.secondary, href: SITE.links.signUp },
    { name: LANDING.pricing.cta, href: SITE.links.signUp },
    { name: LANDING.hero.source, href: SITE.links.github },
    { name: LANDING.cta.source, href: SITE.links.github },
    { name: LANDING.demo.open, href: SITE.links.signIn },
    { name: 'Sign in', href: SITE.links.signIn },
];

test.describe('Landing', () => {
    test.beforeEach(async ({ page }) => {
        await new LandingPage(page).goto();
    });

    test('has one h1 and parseable structured data', async ({ page }) => {
        const landing = new LandingPage(page);

        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        const blocks = await landing.structuredData();
        expect(blocks.length).toBeGreaterThan(0);
        expect(JSON.stringify(blocks)).toContain('"@type":"Organization"');
    });

    test('nav anchors lead to sections on the page', async ({ page }) => {
        const landing = new LandingPage(page);
        const navigation = await landing.showNavigation();

        for (const item of LANDING.nav) {
            await expect(navigation.getByRole('link', { name: item.label, exact: true })).toHaveAttribute(
                'href',
                item.href,
            );
            await expect(landing.section(item.href.slice(1))).toHaveCount(1);
        }
    });

    test('every call to action points where the content says', async ({ page }) => {
        const landing = new LandingPage(page);

        for (const action of CALLS_TO_ACTION) {
            const links = landing.links(new RegExp(`^${escape(action.name)}$`));
            expect(await links.count(), action.name).toBeGreaterThan(0);
            for (const link of await links.all()) {
                await expect(link, action.name).toHaveAttribute('href', action.href);
            }
        }
        await expect(landing.section('demo')).toHaveCount(1);
    });

    test('the FAQ shows the content’s questions and opens each answer by keyboard', async ({ page }) => {
        const landing = new LandingPage(page);
        const items = landing.faqItems();

        await expect(items).toHaveCount(LANDING.faq.items.length);
        for (const [index, item] of LANDING.faq.items.entries()) {
            const question = items.nth(index).getByText(item.q, { exact: true });
            await landing.scrollTo(question);
            await question.focus();
            await question.press('Enter');
            await expect(items.nth(index).getByText(item.a, { exact: true })).toBeVisible();
        }
    });

    test('fits the screen and has no inline styles', async ({ page }) => {
        const landing = new LandingPage(page);
        await landing.scrollToEnd();

        expect(await landing.hasHorizontalScroll()).toBe(false);
        expect(await landing.styledElementCount()).toBe(0);
    });

    test('every heading is fully shown once scrolled to', async ({ page }) => {
        const landing = new LandingPage(page);
        const headings = await landing.main.getByRole('heading').all();

        expect(headings.length).toBeGreaterThan(LANDING.nav.length);
        for (const heading of headings) {
            await landing.scrollTo(heading);
            await expect(heading).toBeInViewport();
            await expect.poll(async () => landing.effectiveOpacity(heading)).toBeGreaterThan(FULLY_SHOWN);
        }
    });

    test('copy buttons put the demo accounts and password on the clipboard', async ({ page, context, baseURL }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], baseURL ? { origin: baseURL } : {});
        const landing = new LandingPage(page);
        const values = [
            ...DEMO.accounts.map((account) => ({ button: `Copy ${account.email}`, value: account.email })),
            { button: 'Copy the demo password', value: DEMO.password },
        ];

        for (const { button, value } of values) {
            const copy = landing.copyButton(button);
            await landing.scrollTo(copy);
            await copy.focus();
            await copy.press('Enter');
            await expect.poll(async () => page.evaluate(async () => navigator.clipboard.readText())).toBe(value);
        }
    });

    test(
        'the phone dock appears after the hero and hides at the closing section',
        { tag: '@phone' },
        async ({ page }) => {
            const landing = new LandingPage(page);

            expect(await landing.isDockShown()).toBe(false);
            await landing.scrollTo(landing.section('features'));
            await expect.poll(async () => landing.isDockShown()).toBe(true);
            await expect(landing.dockMenu).toBeInViewport();
            await landing.scrollTo(landing.section('closing'));
            await expect.poll(async () => landing.isDockShown()).toBe(false);
        },
    );

    test('loads without console errors under the production CSP', async ({ page }) => {
        const csp = productionCsp();
        if (csp === undefined) {
            test.skip(true, 'landing/deploy/nginx.conf is local only');
            return;
        }
        const errors: string[] = [];
        page.on('console', (message: ConsoleMessage) => {
            if (message.type() === 'error') {
                errors.push(message.text());
            }
        });
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/*', async (route) => {
            if (route.request().resourceType() !== 'document') {
                await route.continue();
                return;
            }
            const response = await route.fetch();
            await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
        });
        const landing = new LandingPage(page);

        await landing.goto();
        await landing.scrollToEnd();
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(errors).toEqual([]);
    });

    /**
     * Bug (LD-39): the page still ships `FAQPage` and `SoftwareApplication` JSON-LD, and its `Organization` has no
     * `sameAs` — the rules (and the 2026-11-23 project decision) say both types were removed and `sameAs` added.
     */
    test.fixme('structured data is an Organization with sameAs and a WebSite only', async ({ page }) => {
        const data = JSON.stringify(await new LandingPage(page).structuredData());

        expect(data).toContain('"@type":"WebSite"');
        expect(data).toMatch(/"@type":"Organization"[^}]*"sameAs"/);
        expect(data).not.toContain('"@type":"FAQPage"');
        expect(data).not.toContain('"@type":"SoftwareApplication"');
    });

    /**
     * Bug (LD-48): forbidden strings show on the page, both in the drawn app screens — long dashes ("Waiting for a
     * decision — the longest waiting first", an empty table cell "—") and the seed people's emails
     * (adam.schulz@osdb.io and others). Only the showcase accounts' emails are an allowed exception.
     */
    test.fixme('shows no long dashes and no email but the showcase accounts', async ({ page }) => {
        const landing = new LandingPage(page);
        await landing.scrollToEnd();
        const text = await landing.visibleText();
        const showcaseEmails = new Set<string>(DEMO.accounts.map((account) => account.email));

        expect(text).not.toContain(LONG_DASH);
        expect((text.match(EMAIL) ?? []).filter((email) => !showcaseEmails.has(email))).toEqual([]);
    });
});
