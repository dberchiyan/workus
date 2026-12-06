import { randomUUID } from 'node:crypto';

import { notice } from '../../pages/confirm-dialog.ts';
import { CompanySection, HolidaysSection, SessionsSection, StructureSection } from '../../pages/settings-sections.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import { ApiSession } from '../../support/api.ts';
import { todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { newCompanyName } from '../../support/people.ts';
import { createApprovedCompany, hireReportingTo, signOut } from '../../support/ui-helpers.ts';

const SUFFIX_LENGTH = 8;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Settings', () => {
    test('a person signs out of their other sessions', async ({ apiAs, playwright, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const elsewhere = await ApiSession.signIn(playwright.request, hire.account);
        const page = await signInAs(hire.account);
        const sessions = new SessionsSection(page);

        await sessions.goto();
        await expect(sessions.otherSessions(1)).toBeVisible();
        await sessions.endOthers.click();
        const review = sessions.review();
        await expect(
            review.text('The other device is signed out at once and needs your password to come back.'),
        ).toBeVisible();
        await expect(review.button('Keep them')).toBeFocused();
        await review.button('Sign out 1 session').click();

        await expect(sessions.otherSessions(0)).toBeVisible();
        await expect(sessions.onlyThisDevice).toBeVisible();
        await expect(elsewhere.me()).rejects.toThrow(/answered 401/);
        await elsewhere.dispose();
        await signOut(page);
    });

    test('an admin adds, renames and removes a company holiday', async ({ playwright, signInAs }) => {
        const company = await createApprovedCompany(playwright.request);
        const page = await signInAs(company.owner);
        const holidays = new HolidaysSection(page);
        const name = 'Founders Day';
        const renamed = 'Founders Day off';

        await test.step('add', async () => {
            await holidays.goto();
            await holidays.add(todayIso(), name);
            await expect(holidays.addForm.dialog).toBeHidden();
            await expect(holidays.holiday(name)).toBeVisible();
        });

        await test.step('rename', async () => {
            await holidays.rename(name, renamed);
            await expect(holidays.editForm.dialog).toBeHidden();
            await expect(holidays.holiday(renamed)).toBeVisible();
        });

        await test.step('remove through its confirmation', async () => {
            await holidays.openRemove(renamed);
            await expect(holidays.removeReview.text(/becomes a working day/)).toBeVisible();
            await expect(holidays.removeReview.button('Keep it')).toBeFocused();
            await holidays.removeReview.button(`Remove ${renamed}`).click();
            await expect(holidays.removeReview.dialog).toBeHidden();
            await expect(holidays.holiday(renamed)).toBeHidden();
        });

        await signOut(page);
    });

    test('an admin adds a department and a position in it', async ({ signInAs }) => {
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const structure = new StructureSection(page);
        const suffix = randomUUID().slice(0, SUFFIX_LENGTH);
        const department = `Research ${suffix}`;
        const position = `Research Scientist ${suffix}`;

        await structure.goto();
        await structure.addDepartment(department);
        await expect(structure.department(new RegExp(`^${department} 0 positions`))).toBeVisible();

        await structure.addPosition(position);
        await expect(structure.position(position)).toBeVisible();
        await expect(structure.region.getByRole('button', { name: `Rename ${position}` })).toBeVisible();
        await signOut(page);
    });

    test('an owner renames the company', async ({ playwright, signInAs }) => {
        const company = await createApprovedCompany(playwright.request);
        const page = await signInAs(company.owner);
        const general = new CompanySection(page);
        const newName = newCompanyName();

        await general.goto();
        await expect(general.name).toHaveValue(company.name);
        await general.name.fill(newName);
        await general.save.click();
        await expect(notice(page, 'Company name saved.')).toBeVisible();

        await page.reload();
        await expect(general.name).toHaveValue(newName);
        await signOut(page);
    });
});
