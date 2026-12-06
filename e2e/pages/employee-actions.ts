import { type Locator, type Page } from '@playwright/test';

import { NamedDialog } from './confirm-dialog.ts';

/** The profile's "More actions" menu and the dialogs behind it (terminate, cancel termination, reset password). */
export class EmployeeActions {
    readonly terminateForm: NamedDialog;
    readonly cancelTermination: NamedDialog;
    readonly resetPassword: NamedDialog;
    private readonly menuButton: Locator;

    constructor(
        private readonly page: Page,
        fullName: string,
    ) {
        this.terminateForm = new NamedDialog(page, `Terminate ${fullName}`);
        this.cancelTermination = new NamedDialog(page, 'Cancel termination?');
        this.resetPassword = new NamedDialog(page, 'Reset password');
        this.menuButton = page.getByRole('button', { name: `More actions for ${fullName}` });
    }

    async choose(action: 'Terminate…' | 'Cancel termination…' | 'Reset password'): Promise<void> {
        await this.menuButton.click();
        await this.page.getByRole('menuitem', { name: action }).click();
    }

    async pickReason(reason: string): Promise<void> {
        await this.terminateForm.dialog.getByRole('combobox', { name: 'Reason' }).click();
        await this.page.getByRole('option', { name: reason, exact: true }).click();
    }

    /** The generated password in the credentials card — the definition shaped like one (16 characters, no spaces). */
    newPassword(): Locator {
        return this.resetPassword.dialog.getByRole('definition').filter({ hasText: /^\S{16}$/ });
    }

    async finishReset(): Promise<void> {
        await this.resetPassword.dialog.getByLabel('I have saved the password').check();
        await this.resetPassword.button('Done').click();
    }
}

/** The Review tab's list: edit and delete a review. */
export class ReviewList {
    readonly editForm: NamedDialog;
    readonly deleteReview: NamedDialog;

    constructor(private readonly page: Page) {
        this.editForm = new NamedDialog(page, 'Edit review');
        this.deleteReview = new NamedDialog(page, 'Delete this review?');
    }

    review(title: string): Locator {
        return this.page.getByRole('button', { name: title, exact: true });
    }

    editButton(title: string): Locator {
        return this.page.getByRole('button', { name: `Edit “${title}”` });
    }

    deleteButton(title: string): Locator {
        return this.page.getByRole('button', { name: `Delete “${title}”` });
    }

    async complete(title: string, salary: string): Promise<void> {
        await this.editForm.field('Title').fill(title);
        await this.editForm.dialog.getByRole('combobox', { name: 'Status' }).click();
        await this.page.getByRole('option', { name: 'Completed', exact: true }).click();
        await this.editForm.field('New salary (USD per month)').fill(salary);
        await this.editForm.button('Save changes').click();
    }

    currentSalary(amount: string): Locator {
        return this.page.getByRole('tabpanel', { name: 'Review' }).getByText(amount, { exact: true }).first();
    }
}
