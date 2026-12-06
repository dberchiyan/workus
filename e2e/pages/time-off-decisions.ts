import { type Locator, type Page } from '@playwright/test';

import { NamedDialog } from './confirm-dialog.ts';

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rejecting a request from the admins' Requests page: its button and the review step it opens. */
export class RejectRequest {
    readonly review: NamedDialog;

    constructor(private readonly page: Page) {
        this.review = new NamedDialog(page, 'Reject this request?');
    }

    rejectButton(fullName: string): Locator {
        return this.page.getByRole('button', { name: new RegExp(`^Reject the .+ request of ${escape(fullName)}`) });
    }

    async confirm(reason: string): Promise<void> {
        await this.review.field('Reason (optional)').fill(reason);
        await this.review.button('Reject request').click();
    }
}

/** One request opened in a dialog in place (Requests, Calendar, dashboard): details and the decisions. */
export class RequestDialog {
    readonly dialog: Locator;

    constructor(page: Page, fullName: string) {
        this.dialog = page.getByRole('dialog', { name: new RegExp(`^${escape(fullName)}’s request`) });
    }

    button(name: string): Locator {
        return this.dialog.getByRole('button', { name, exact: true });
    }

    text(content: string): Locator {
        return this.dialog.getByText(content);
    }
}

/** The employee's own requests on their dashboard: details, the decision and cancelling. */
export class MyRequests {
    readonly region: Locator;
    readonly cancelReview: NamedDialog;

    constructor(page: Page) {
        this.region = page.getByRole('region', { name: 'Your requests' });
        this.cancelReview = new NamedDialog(page, 'Cancel this request?');
    }

    async openDetails(): Promise<void> {
        await this.region.getByRole('button', { name: /^Show details of the Vacation request/ }).click();
    }

    status(name: string): Locator {
        return this.region.getByText(name, { exact: true }).filter({ visible: true }).first();
    }

    text(content: string | RegExp): Locator {
        return this.region.getByText(content).filter({ visible: true }).first();
    }

    cancelButton(): Locator {
        return this.region.getByRole('button', { name: 'Cancel request', exact: true });
    }
}

/** The shared calendar: a month of people and their requests. */
export class CalendarPage {
    readonly search: Locator;

    constructor(private readonly page: Page) {
        this.search = page.getByRole('searchbox', { name: 'Search by employee' });
    }

    /** Opens the month (`YYYY-MM`) a request falls in. */
    async goto(month: string): Promise<void> {
        await this.page.goto(`/calendar?month=${month}`);
    }

    /** A person's request bar, named by type and status (`Vacation, Pending: …`). */
    requestBar(fullName: string, status: string): Locator {
        return this.page
            .getByRole('row', { name: new RegExp(`^${escape(fullName)}`) })
            .getByRole('link', { name: new RegExp(`^Vacation, ${status}:`) });
    }
}
