import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type Locator, type Page } from '@playwright/test';

const NGINX_CONF = resolve(import.meta.dirname, '../../landing/deploy/nginx.conf');
const CSP_MAP = /map \$host \$workus_landing_csp \{\s*default "([^"]+)";/;
const DROPPED_DIRECTIVE = 'upgrade-insecure-requests';

/**
 * The production Content-Security-Policy of the landing, read from the proxy config. `upgrade-insecure-requests` is
 * dropped: the preview serves plain http, where it would rewrite every asset to an https URL nobody answers. The
 * config is local only (excluded from git), so without it, as in CI, there is no policy to test.
 */
export const productionCsp = (): string | undefined => {
    if (!existsSync(NGINX_CONF)) {
        return undefined;
    }
    const match = CSP_MAP.exec(readFileSync(NGINX_CONF, 'utf8'));
    if (!match?.[1]) {
        throw new Error(`No landing CSP found in ${NGINX_CONF}`);
    }
    return match[1]
        .split(';')
        .map((directive) => directive.trim())
        .filter((directive) => directive && directive !== DROPPED_DIRECTIVE)
        .join('; ');
};

/** The public landing page: its header, sections, phone dock and demo copy buttons. */
export class LandingPage {
    readonly main: Locator;
    readonly dockMenu: Locator;

    constructor(private readonly page: Page) {
        this.main = page.getByRole('main');
        this.dockMenu = page.getByRole('button', { name: 'Menu', exact: true });
    }

    async goto(): Promise<void> {
        await this.page.goto('/');
    }

    /**
     * The main navigation as the visitor reaches it: in the header on wide screens, behind the menu button on phones —
     * opened by keyboard (LD-49), since the header is sticky.
     */
    async showNavigation(): Promise<Locator> {
        const menuButton = this.page.getByRole('button', { name: 'Open menu' });
        if (await menuButton.isVisible()) {
            await menuButton.focus();
            await menuButton.press('Enter');
        }
        return this.page.getByRole('navigation', { name: 'Main' });
    }

    links(name: string | RegExp): Locator {
        return this.page.getByRole('link', { name, includeHidden: true });
    }

    section(id: string): Locator {
        return this.page.locator(`section#${id}`);
    }

    faqItems(): Locator {
        return this.section('faq').getByRole('group');
    }

    copyButton(name: string): Locator {
        return this.page.getByRole('button', { name, exact: true });
    }

    /** Scrolls the element to the top of the viewport at once — smooth scrolling would race the assertions. */
    async scrollTo(target: Locator): Promise<void> {
        await target.evaluate((element) => {
            element.scrollIntoView({ behavior: 'instant', block: 'center' });
        });
    }

    async scrollToEnd(): Promise<void> {
        await this.page.evaluate(() => {
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        });
    }

    async isDockShown(): Promise<boolean> {
        return this.page.evaluate(() => document.documentElement.hasAttribute('data-dock-shown'));
    }

    /** The opacity a reader sees: the element's own times every ancestor's (reveal animations fade a wrapper). */
    async effectiveOpacity(target: Locator): Promise<number> {
        return target.evaluate((element) => {
            let opacity = 1;
            for (let node: Element | null = element; node; node = node.parentElement) {
                opacity *= Number(getComputedStyle(node).opacity);
            }
            return opacity;
        });
    }

    async hasHorizontalScroll(): Promise<boolean> {
        return this.page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    }

    async visibleText(): Promise<string> {
        return this.page.locator('body').innerText();
    }

    async styledElementCount(): Promise<number> {
        return this.page.locator('[style]').count();
    }

    async structuredData(): Promise<unknown[]> {
        const blocks = await this.page.locator('script[type="application/ld+json"]').allTextContents();
        return blocks.map((block): unknown => JSON.parse(block));
    }
}
