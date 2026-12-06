import { type Browser, type Page } from '@playwright/test';

import { EmployeeActions } from '../../pages/employee-actions.ts';
import { EmployeeProfilePage } from '../../pages/employee-profile-page.ts';
import { EmployeesPage } from '../../pages/employees-page.ts';
import { SignInPage } from '../../pages/sign-in-page.ts';
import { MyTimeOff } from '../../pages/time-off.ts';
import { type Account, ACCOUNTS } from '../../support/accounts.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { hireReportingTo, signOut } from '../../support/ui-helpers.ts';

const ACCESS_ENDED = 'Your access to Workus has ended — contact your administrator';

/** Signs in through the form in a browser of its own, as the person would on their own device. */
const signInFresh = async (browser: Browser, account: Account): Promise<Page> => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const signIn = new SignInPage(page);
    await signIn.goto();
    await signIn.signIn(account.email, account.password);
    return page;
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Employee lifecycle', () => {
    test('an admin terminates a person, who can no longer sign in, then cancels the termination', async ({
        apiAs,
        browser,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await signInAs(ACCOUNTS.osdbAdmin);
        const profile = new EmployeeProfilePage(admin);
        const actions = new EmployeeActions(admin, hire.person.fullName);

        await test.step('the termination form names the consequence before the button', async () => {
            await profile.goto(hire.id);
            await actions.choose('Terminate…');
            await expect(
                actions.terminateForm.text(
                    `${hire.person.firstName} will be terminated right away and drop out of the active list.`,
                ),
            ).toBeVisible();
            await actions.pickReason('End of contract');
            await actions.terminateForm.button(`Terminate ${hire.person.fullName}`).click();
            await expect(actions.terminateForm.dialog).toBeHidden();
            await expect(admin.getByText(/^Terminated on .+ · End of contract$/)).toBeVisible();
        });

        await test.step('the person is refused at sign-in', async () => {
            const page = await signInFresh(browser, hire.account);
            await expect(new SignInPage(page).error(ACCESS_ENDED)).toBeVisible();
            await page.context().close();
        });

        await test.step('cancelling the termination asks first, with Keep it focused', async () => {
            await actions.choose('Cancel termination…');
            await expect(actions.cancelTermination.text(/will be active again/)).toBeVisible();
            await expect(actions.cancelTermination.button('Keep it')).toBeFocused();
            await actions.cancelTermination.button('Cancel termination').click();
            await expect(actions.cancelTermination.dialog).toBeHidden();
            await expect(admin.getByText('Active', { exact: true })).toBeVisible();
        });

        await test.step('the person signs in again', async () => {
            const page = await signInFresh(browser, hire.account);
            await expect(new MyTimeOff(page).heading).toBeVisible();
            await signOut(page);
            await page.context().close();
        });

        await signOut(admin);
    });

    test('an admin resets a password and the new one is shown once', async ({ apiAs, browser, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await signInAs(ACCOUNTS.osdbAdmin);
        const actions = new EmployeeActions(admin, hire.person.fullName);
        let password = '';

        await test.step('the admin confirms the reset and reads the one-time password', async () => {
            await new EmployeeProfilePage(admin).goto(hire.id);
            await actions.choose('Reset password');
            await expect(actions.resetPassword.text(/The current one stops working/)).toBeVisible();
            await expect(actions.resetPassword.button('Cancel')).toBeFocused();
            await actions.resetPassword.button('Reset password').click();
            await expect(actions.resetPassword.text(`New password for ${hire.person.fullName}`)).toBeVisible();
            await expect(actions.resetPassword.text('The only time you see this password')).toBeVisible();
            password = (await actions.newPassword().innerText()).trim();
            expect(password).not.toBe(hire.account.password);
            await actions.finishReset();
            await expect(actions.resetPassword.dialog).toBeHidden();
        });

        await test.step('the old password stops working and the new one signs in', async () => {
            const old = await signInFresh(browser, hire.account);
            await expect(new SignInPage(old).error('Invalid email or password')).toBeVisible();
            await old.context().close();
            const page = await signInFresh(browser, { ...hire.account, password });
            await expect(new MyTimeOff(page).heading).toBeVisible();
            await signOut(page);
            await page.context().close();
        });

        await signOut(admin);
    });

    test(
        'an admin finds a person in the list and opens the profile',
        { tag: '@mobile' },
        async ({ apiAs, signInAs }) => {
            const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
            const page = await signInAs(ACCOUNTS.osdbAdmin);
            const employees = new EmployeesPage(page);

            await employees.goto();
            await employees.search.fill(hire.person.lastName);
            await employees.row(hire.person.fullName).click();

            await expect(new EmployeeProfilePage(page).heading(hire.person.fullName)).toBeVisible();
            await signOut(page);
        },
    );
});
