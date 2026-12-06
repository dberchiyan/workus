import { notice } from '../../pages/confirm-dialog.ts';
import { RequestsPage } from '../../pages/time-off.ts';
import { CalendarPage, MyRequests, RejectRequest, RequestDialog } from '../../pages/time-off-decisions.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { hireReportingTo, requestVacation, signOut, upcomingPeriod } from '../../support/ui-helpers.ts';

const MONTH_LENGTH = 7;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Time-off decisions', () => {
    test(
        'an admin rejects a request with a reason and the employee sees it',
        { tag: '@mobile' },
        async ({ apiAs, httpAs, signInAs }) => {
            const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
            await requestVacation(await httpAs(hire.account), upcomingPeriod(), 'Family wedding');
            const reason = 'Release week, please pick other days';

            await test.step('the responsible admin rejects it through the review step', async () => {
                const admin = await signInAs(ACCOUNTS.osdbAdmin);
                const requests = new RequestsPage(admin);
                const reject = new RejectRequest(admin);
                await requests.gotoRequestsOf(hire.person.fullName);
                await reject.rejectButton(hire.person.fullName).click();
                await expect(reject.review.text(/will be rejected and the days return to the balance/)).toBeVisible();
                await expect(reject.review.button('Keep it')).toBeFocused();
                await reject.confirm(reason);
                await expect(notice(admin, `Rejected: ${hire.person.fullName}`)).toBeVisible();
                await expect(reject.rejectButton(hire.person.fullName)).toBeHidden();
                await signOut(admin);
            });

            await test.step('the employee sees the decision and its reason', async () => {
                const employee = await signInAs(hire.account);
                const mine = new MyRequests(employee);
                await mine.openDetails();
                await expect(mine.status('Rejected')).toBeVisible();
                await expect(mine.text(`Reason from ${ACCOUNTS.osdbAdmin.name}`)).toBeVisible();
                await expect(mine.text(reason)).toBeVisible();
                await signOut(employee);
            });
        },
    );

    test('an employee cancels their own pending request', async ({ apiAs, httpAs, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        await requestVacation(await httpAs(hire.account), upcomingPeriod(), 'Dentist and a long weekend');
        const page = await signInAs(hire.account);
        const mine = new MyRequests(page);

        await mine.openDetails();
        await expect(mine.status('Pending')).toBeVisible();
        await mine.cancelButton().click();
        await expect(mine.cancelReview.text(/will be canceled\. This can’t be undone/)).toBeVisible();
        await expect(mine.cancelReview.button('Keep it')).toBeFocused();
        await mine.cancelReview.button('Cancel request').click();

        await expect(notice(page, 'Request canceled')).toBeVisible();
        await expect(mine.status('Canceled')).toBeVisible();
        await signOut(page);
    });

    test('the calendar opens a request in place and the admin approves it there', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const period = upcomingPeriod();
        const requestId = await requestVacation(await httpAs(hire.account), period, 'Hiking trip');
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const calendar = new CalendarPage(page);
        const request = new RequestDialog(page, hire.person.fullName);

        await calendar.goto(period.startsAt.slice(0, MONTH_LENGTH));
        await calendar.search.fill(hire.person.lastName);
        await expect(page).toHaveURL(/[?&]search=/);
        await calendar.requestBar(hire.person.fullName, 'Pending').click();

        await expect(request.dialog).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/calendar\\?.*request=${requestId}`));
        await request.button('Approve').click();
        await expect(request.text(`${ACCOUNTS.osdbAdmin.name} approved it`)).toBeVisible();
        await expect(request.button('Approve')).toBeHidden();

        await request.button('Close').click();
        await expect(request.dialog).toBeHidden();
        await expect(page).toHaveURL(/\/calendar/);
        await expect(calendar.requestBar(hire.person.fullName, 'Approved')).toBeVisible();
        await signOut(page);
    });
});
