import { EmployeeProfilePage } from '../../pages/employee-profile-page.ts';
import { CommandMenu, InsightsPage, NotificationsPanel } from '../../pages/shell-tools.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { approveRequest, hireReportingTo, requestVacation, signOut, upcomingPeriod } from '../../support/ui-helpers.ts';

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Shell', () => {
    test('the bell shows an unread decision and marks it read', async ({ apiAs, httpAs, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const requestId = await requestVacation(await httpAs(hire.account), upcomingPeriod(), 'Ski week');
        await approveRequest(await httpAs(ACCOUNTS.osdbAdmin), requestId);
        const page = await signInAs(hire.account);
        const notifications = new NotificationsPanel(page);

        await expect(notifications.bell(1)).toBeVisible();
        await notifications.open();
        await expect(notifications.item(`Unread: ${ACCOUNTS.osdbAdmin.name} approved your vacation`)).toBeVisible();
        await notifications.markAllRead();
        await expect(notifications.item(`${ACCOUNTS.osdbAdmin.name} approved your vacation`)).toBeVisible();
        await expect(notifications.item(/^Unread: /)).toHaveCount(0);

        await page.reload();
        await expect(notifications.bell()).toBeVisible();
        await signOut(page);
    });

    test('the command menu opens a page and finds a person', async ({ apiAs, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const commands = new CommandMenu(page);

        await test.step('a page by name', async () => {
            await commands.open();
            await expect(commands.input).toBeFocused();
            await commands.go('Calendar');
            await expect(page).toHaveURL(/\/calendar$/);
            await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
        });

        await test.step('a person by name', async () => {
            await commands.open();
            await commands.input.fill(hire.person.lastName);
            await expect(commands.option(new RegExp(`^${hire.person.fullName}`))).toBeVisible();
            await commands.input.press('Enter');
            await expect(new EmployeeProfilePage(page).heading(hire.person.fullName)).toBeVisible();
        });

        await signOut(page);
    });

    test('Insights shows the year’s figures to a Business company', async ({ signInAs }) => {
        const page = await signInAs(ACCOUNTS.osdbOwner);
        const insights = new InsightsPage(page);
        const month = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date());

        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Insights' }).click();
        await expect(insights.heading).toBeVisible();
        await expect(insights.upgradePrompt).toBeHidden();
        const headcount = insights.section('Number of employees');
        await expect(headcount.getByRole('button', { name: new RegExp(`^${month}: \\d+ employed$`) })).toBeVisible();
        await expect(
            insights.section('Staff turnover').getByRole('button', { name: /^January: \d+ hired, \d+ left$/ }),
        ).toBeVisible();

        await headcount.getByRole('button', { name: 'Show as a table' }).click();
        await expect(headcount.getByRole('table')).toBeVisible();
        await signOut(page);
    });
});
