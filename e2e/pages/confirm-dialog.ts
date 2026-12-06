import { type Locator, type Page } from '@playwright/test';

/** A dialog found by its title: the review step of an irreversible action, or a small form. */
export class NamedDialog {
    readonly dialog: Locator;

    constructor(page: Page, title: string | RegExp) {
        this.dialog = page.getByRole('dialog', { name: title });
    }

    button(name: string): Locator {
        return this.dialog.getByRole('button', { name, exact: true });
    }

    field(label: string): Locator {
        return this.dialog.getByRole('textbox', { name: label, exact: true });
    }

    text(content: string | RegExp): Locator {
        return this.dialog.getByText(content);
    }
}

/** The short confirmation a finished action leaves in a live region (a polite status or an assertive alert). */
export const notice = (page: Page, text: string | RegExp): Locator =>
    page.getByRole('status').or(page.getByRole('alert')).filter({ hasText: text });
