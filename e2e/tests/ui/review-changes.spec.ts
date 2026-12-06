import { notice } from '../../pages/confirm-dialog.ts';
import { ReviewList } from '../../pages/employee-actions.ts';
import { EmployeeProfilePage } from '../../pages/employee-profile-page.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import { type ApiSession } from '../../support/api.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import { formatDay, type Hire, hireReportingTo, scheduleReview, signOut } from '../../support/ui-helpers.ts';

const REVIEW_IN_DAYS = 14;

interface Arranged {
    hire: Hire;
    title: string;
    reviewedAt: string;
}

/** A fresh person with one scheduled review the admin is responsible for. */
const arrangeReview = async (adminApi: ApiSession, adminHttp: HttpClient): Promise<Arranged> => {
    const hire = await hireReportingTo(adminApi);
    const { id: adminId } = await adminApi.me();
    const title = `Mid-year check ${hire.person.lastName}`;
    const reviewedAt = addDays(todayIso(), REVIEW_IN_DAYS);
    await scheduleReview(adminHttp, hire.id, { title, reviewedAt, responsibleUserId: adminId });
    return { hire, title, reviewedAt };
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Review changes', () => {
    test('an admin completes a review with a raise, then deletes it through its confirmation', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const { hire, title } = await arrangeReview(await apiAs(ACCOUNTS.osdbAdmin), await httpAs(ACCOUNTS.osdbAdmin));
        const completedTitle = `Year-end check ${hire.person.lastName}`;
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const profile = new EmployeeProfilePage(page);
        const reviews = new ReviewList(page);

        await test.step('the admin completes the review with a new salary', async () => {
            await profile.goto(hire.id);
            await profile.openTab('Review');
            await reviews.editButton(title).click();
            await reviews.complete(completedTitle, '4600');
            await expect(notice(page, `Review “${completedTitle}” was saved`)).toBeVisible();
            await expect(reviews.review(completedTitle)).toBeVisible();
            await expect(reviews.currentSalary('$4,600')).toBeVisible();
        });

        await test.step('deleting asks first, names the salary it takes away, and Cancel has focus', async () => {
            await reviews.deleteButton(completedTitle).click();
            await expect(
                reviews.deleteReview.text('Its salary ($4,600) will also leave the salary history.'),
            ).toBeVisible();
            await expect(reviews.deleteReview.button('Cancel')).toBeFocused();
            await reviews.deleteReview.button('Delete review').click();
            await expect(notice(page, `Review “${completedTitle}” was deleted`)).toBeVisible();
            await expect(reviews.review(completedTitle)).toBeHidden();
            await expect(reviews.currentSalary('$4,200')).toBeVisible();
        });

        await signOut(page);
    });

    /**
     * Bug: two review texts show a raw placeholder. The salary change reads "+9.5% since {{date}}" and the delete
     * confirmation "“…” from {{date}} will be deleted" — both components pass `reviewedAt` while the texts expect
     * `date` (frontend `salary-overview.tsx` → `salary.change`, `delete-review-dialog.tsx` → `delete.body`).
     */
    test.fixme('review texts name the dates they refer to', async ({ apiAs, httpAs, signInAs }) => {
        const { hire, title, reviewedAt } = await arrangeReview(
            await apiAs(ACCOUNTS.osdbAdmin),
            await httpAs(ACCOUNTS.osdbAdmin),
        );
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const profile = new EmployeeProfilePage(page);
        const reviews = new ReviewList(page);

        await profile.goto(hire.id);
        await profile.openTab('Review');
        await reviews.editButton(title).click();
        await reviews.complete(title, '4600');
        await expect(page.getByText(`+9.5% since ${formatDay(todayIso())}`)).toBeVisible();

        await reviews.deleteButton(title).click();
        await expect(
            reviews.deleteReview.text(`“${title}” from ${formatDay(reviewedAt)} will be deleted.`),
        ).toBeVisible();
        await reviews.deleteReview.button('Cancel').click();
        await signOut(page);
    });
});
