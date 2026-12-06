import { type Locator, type Page } from '@playwright/test';

/** The top bar's bell and the notifications panel it opens. */
export class NotificationsPanel {
    readonly panel: Locator;

    constructor(private readonly page: Page) {
        this.panel = page.getByRole('dialog', { name: 'Notifications' });
    }

    bell(unread?: number): Locator {
        const name = unread ? `Notifications, ${unread} unread` : 'Notifications';
        return this.page.getByRole('banner').getByRole('button', { name, exact: true });
    }

    async open(): Promise<void> {
        await this.page
            .getByRole('banner')
            .getByRole('button', { name: /^Notifications/ })
            .click();
    }

    item(text: string | RegExp): Locator {
        return this.panel.getByRole('link', { name: text });
    }

    async markAllRead(): Promise<void> {
        await this.panel.getByRole('button', { name: 'Mark all as read' }).click();
    }
}

/** The command menu (Ctrl+K): pages, settings and people in one search box. */
export class CommandMenu {
    readonly dialog: Locator;
    readonly input: Locator;

    constructor(private readonly page: Page) {
        this.dialog = page.getByRole('dialog', { name: 'Command menu' });
        this.input = this.dialog.getByRole('combobox', { name: 'Search pages, settings, people…' });
    }

    /** The shortcut is listened for by the top bar's search button, so it waits for the shell to be on screen. */
    async open(): Promise<void> {
        await this.page.getByRole('button', { name: /^Search and commands/ }).waitFor();
        await this.page.keyboard.press('ControlOrMeta+k');
    }

    option(name: string | RegExp): Locator {
        return this.dialog.getByRole('option', { name });
    }

    /** Types a query and opens the highlighted result with Enter, as a keyboard user does. */
    async go(query: string): Promise<void> {
        await this.input.fill(query);
        await this.input.press('Enter');
    }
}

/** Insights: the year's figures for the whole company. */
export class InsightsPage {
    readonly heading: Locator;
    readonly upgradePrompt: Locator;

    constructor(private readonly page: Page) {
        this.heading = page.getByRole('heading', { name: 'Insights', level: 1 });
        this.upgradePrompt = page.getByRole('link', { name: 'See plans' });
    }

    section(name: string): Locator {
        return this.page.getByRole('region', { name });
    }
}
