import { type Locator, type Page } from '@playwright/test';

import { NamedDialog } from './confirm-dialog.ts';

/** Settings → Sessions: this device, the others, and signing the others out. */
export class SessionsSection {
    readonly region: Locator;
    readonly endOthers: Locator;
    readonly onlyThisDevice: Locator;

    constructor(private readonly page: Page) {
        this.region = page.getByRole('region', { name: 'Sessions' });
        this.endOthers = this.region.getByRole('button', { name: 'Sign out of other sessions' });
        this.onlyThisDevice = this.region.getByText('Only this device is signed in.');
    }

    async goto(): Promise<void> {
        await this.page.goto('/settings/sessions');
    }

    otherSessions(count: number): Locator {
        return this.region.getByRole('heading', { name: new RegExp(`^Other sessions? · ${count}$`) });
    }

    review(): NamedDialog {
        return new NamedDialog(this.page, 'Sign out of other sessions?');
    }
}

/** Settings → Holidays: the year's list and the add / edit / remove dialogs. */
export class HolidaysSection {
    readonly region: Locator;
    readonly addForm: NamedDialog;
    readonly editForm: NamedDialog;
    readonly removeReview: NamedDialog;

    constructor(private readonly page: Page) {
        this.region = page.getByRole('region', { name: 'Company holidays' });
        this.addForm = new NamedDialog(page, 'Add a holiday');
        this.editForm = new NamedDialog(page, 'Edit the holiday');
        this.removeReview = new NamedDialog(page, 'Remove this holiday?');
    }

    async goto(): Promise<void> {
        await this.page.goto('/settings/holidays');
    }

    holiday(name: string): Locator {
        return this.region.getByRole('listitem').filter({ hasText: `: ${name}` });
    }

    async add(day: string, name: string): Promise<void> {
        await this.region.getByRole('button', { name: 'Add holiday' }).click();
        await this.addForm.field('Date').fill(day);
        await this.addForm.field('Name').fill(name);
        await this.addForm.button('Add holiday').click();
    }

    async rename(name: string, newName: string): Promise<void> {
        await this.region.getByRole('button', { name: `Edit ${name}` }).click();
        await this.editForm.field('Name').fill(newName);
        await this.editForm.button('Save').click();
    }

    async openRemove(name: string): Promise<void> {
        await this.region.getByRole('button', { name: `Remove ${name}` }).click();
    }
}

/** Settings → Structure: departments and the positions in them, edited in place. */
export class StructureSection {
    readonly region: Locator;

    constructor(private readonly page: Page) {
        this.region = page.getByRole('region', { name: 'Company structure' });
    }

    async goto(): Promise<void> {
        await this.page.goto('/settings/structure');
    }

    department(name: string | RegExp): Locator {
        return this.region.getByRole('navigation', { name: 'Departments' }).getByRole('button', { name });
    }

    position(title: string): Locator {
        return this.region.getByRole('listitem').filter({ hasText: title });
    }

    async addDepartment(name: string): Promise<void> {
        await this.region.getByRole('button', { name: 'Add department' }).click();
        await this.region.getByRole('textbox', { name: 'Department name' }).fill(name);
        await this.region.getByRole('button', { name: 'Save', exact: true }).click();
    }

    async addPosition(title: string): Promise<void> {
        await this.region.getByRole('button', { name: 'Add position' }).click();
        await this.region.getByRole('textbox', { name: 'Position title' }).fill(title);
        await this.region.getByRole('button', { name: 'Save', exact: true }).click();
    }
}

/** Settings → General: the company's name (owners only). */
export class CompanySection {
    readonly name: Locator;
    readonly save: Locator;

    constructor(private readonly page: Page) {
        const region = page.getByRole('region', { name: 'Company' });
        this.name = region.getByRole('textbox', { name: 'Company name' });
        this.save = region.getByRole('button', { name: 'Save', exact: true });
    }

    async goto(): Promise<void> {
        await this.page.goto('/settings/organisation');
    }
}
