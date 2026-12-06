import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import {
    addReview,
    type EmployeeReviews,
    expectedPercent,
    hireEmployee,
    listReviews,
    type Review,
    userIdOf,
    wireAmount,
} from '../../support/review-helpers.ts';

const DOMAIN = 'osdb.io';

const usd = (amount: string): { amount: string; currency: string } => ({ amount: wireAmount(amount), currency: 'USD' });

/** Hires a person who started a year ago with the given salary, so reviews can be dated after the start. */
const hireAYearAgo = async (admin: HttpClient, startingSalary: string): Promise<{ id: string; startsAt: string }> => {
    const startsAt = addDays(todayIso(), -365);
    const hired = await hireEmployee(admin, DOMAIN, { startsAt, startingSalary });
    return { id: hired.id, startsAt };
};

const salaryOf = async (admin: HttpClient, employeeId: string): Promise<EmployeeReviews['salary']> =>
    (await listReviews(admin, employeeId)).body.salary;

test.describe('Salary history API', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('amounts travel as strings with four places, exactly as entered', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireAYearAgo(admin, '1');
        const inputs = ['4321.56', '4500.5', ' 4700 ', '0.01', '9999999999999.99', '0001234.10'];

        const stored: Review[] = [];
        for (const [index, salary] of inputs.entries()) {
            stored.push(
                await addReview(admin, hired.id, {
                    status: 'COMPLETED',
                    salary,
                    reviewedAt: addDays(hired.startsAt, index + 1),
                    responsibleUserIds: [adminId],
                }),
            );
        }

        expect(stored.map((review) => review.salary)).toEqual([
            { amount: '4321.5600', currency: 'USD' },
            { amount: '4500.5000', currency: 'USD' },
            { amount: '4700.0000', currency: 'USD' },
            { amount: '0.0100', currency: 'USD' },
            { amount: '9999999999999.9900', currency: 'USD' },
            { amount: '1234.1000', currency: 'USD' },
        ]);
        const { body } = await listReviews(admin, hired.id);
        const amounts = [
            body.salary.current?.amount,
            body.salary.previous?.amount,
            ...body.salary.history.map((point) => point.salary.amount),
            ...body.content.map((review) => review.salary?.amount),
        ];
        expect(amounts.every((amount) => typeof amount === 'string')).toBe(true);
        expect(typeof body.salary.changePercent).toBe('string');
        expect(body.salary.current).toEqual(usd('1234.10'));
        expect(body.salary.previous).toEqual(usd('9999999999999.99'));
        expect(body.salary.changePercent).toBe(expectedPercent('1234.1000', '9999999999999.9900'));
    });

    test('current and previous salary come from completed reviews only, by review date', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireAYearAgo(admin, '4000');
        const day = (offset: number): string => addDays(hired.startsAt, offset);

        await addReview(admin, hired.id, {
            status: 'COMPLETED',
            salary: '4500.50',
            reviewedAt: day(180),
            responsibleUserIds: [adminId],
        });
        await addReview(admin, hired.id, { status: 'SCHEDULED', reviewedAt: day(400), responsibleUserIds: [adminId] });
        await addReview(admin, hired.id, {
            status: 'SCHEDULED',
            salary: '8000',
            reviewedAt: day(300),
            responsibleUserIds: [adminId],
        });
        await addReview(admin, hired.id, {
            status: 'CANCELED',
            salary: '9999',
            reviewedAt: day(310),
            responsibleUserIds: [adminId],
        });

        const salary = await salaryOf(admin, hired.id);

        expect(salary.current).toEqual(usd('4500.50'));
        expect(salary.previous).toEqual(usd('4000'));
        expect(salary.changePercent).toBe(expectedPercent('4500.50', '4000'));
        expect(salary.changePercent).toBe('12.5');
        expect(salary.history).toEqual([
            { reviewedAt: hired.startsAt, salary: usd('4000') },
            { reviewedAt: day(180), salary: usd('4500.50') },
        ]);
    });

    test('a review entered late but dated earlier slots into the history by date', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireAYearAgo(admin, '3000');
        const day = (offset: number): string => addDays(hired.startsAt, offset);

        await addReview(admin, hired.id, {
            status: 'COMPLETED',
            salary: '3600',
            reviewedAt: day(200),
            responsibleUserIds: [adminId],
        });
        await addReview(admin, hired.id, {
            status: 'COMPLETED',
            salary: '3300.33',
            reviewedAt: day(100),
            responsibleUserIds: [adminId],
        });

        const salary = await salaryOf(admin, hired.id);

        expect(salary.history.map((point) => point.salary.amount)).toEqual(['3000.0000', '3300.3300', '3600.0000']);
        expect(salary.current).toEqual(usd('3600'));
        expect(salary.previous).toEqual(usd('3300.33'));
        expect(salary.changePercent).toBe(expectedPercent('3600', '3300.33'));
        expect(salary.changePercent).toBe('9.1');
    });

    test('the change is rounded half up to one decimal, in both directions', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const cases: [string, string, string][] = [
            ['4000', '4002', '0.1'],
            ['4000', '3998', '-0.1'],
            ['4500.50', '4200.25', '-6.7'],
            ['3000', '3000', '0.0'],
            ['3', '4', '33.3'],
            ['3', '5', '66.7'],
            ['0.01', '9999999999999.99', '99999999999999800.0'],
        ];

        for (const [previous, current, percent] of cases) {
            const hired = await hireAYearAgo(admin, previous);
            await addReview(admin, hired.id, {
                status: 'COMPLETED',
                salary: current,
                reviewedAt: addDays(hired.startsAt, 30),
                responsibleUserIds: [adminId],
            });

            const salary = await salaryOf(admin, hired.id);

            expect(salary.changePercent, `${previous} → ${current}`).toBe(percent);
            expect(salary.changePercent, `${previous} → ${current}`).toBe(expectedPercent(current, previous));
        }
    });

    test('editing a salary, cancelling a review and deleting one rewrite the history', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireAYearAgo(admin, '4000');
        const day = (offset: number): string => addDays(hired.startsAt, offset);
        const middle = await addReview(admin, hired.id, {
            status: 'COMPLETED',
            salary: '4400',
            reviewedAt: day(100),
            responsibleUserIds: [adminId],
        });
        const latest = await addReview(admin, hired.id, {
            status: 'COMPLETED',
            salary: '5000',
            reviewedAt: day(200),
            responsibleUserIds: [adminId],
        });
        const path = (review: Review): string => `/api/v1/employees/${hired.id}/reviews/${review.id}`;
        const edit = (review: Review, changes: Record<string, unknown>): Record<string, unknown> => ({
            title: review.title,
            reviewedAt: review.reviewedAt,
            status: review.status,
            salary: review.salary?.amount.replace(/0+$/, '').replace(/\.$/, ''),
            responsibleUserIds: [adminId],
            version: review.version,
            ...changes,
        });

        await test.step('a corrected salary replaces the old one', async () => {
            const result = await admin.put<Review>(path(latest), edit(latest, { salary: '4840.20' }));
            expect(result.status).toBe(200);
            const salary = await salaryOf(admin, hired.id);
            expect(salary.current).toEqual(usd('4840.20'));
            expect(salary.changePercent).toBe(expectedPercent('4840.20', '4400'));
            expect(salary.changePercent).toBe('10.0');
        });

        await test.step('a review switched to cancelled leaves the history', async () => {
            const result = await admin.put<Review>(path(middle), edit(middle, { status: 'CANCELED' }));
            expect(result.status).toBe(200);
            const salary = await salaryOf(admin, hired.id);
            expect(salary.history.map((point) => point.reviewedAt)).toEqual([hired.startsAt, day(200)]);
            expect(salary.previous).toEqual(usd('4000'));
            expect(salary.changePercent).toBe(expectedPercent('4840.20', '4000'));
        });

        await test.step('deleting the latest review brings the earlier salary back as current', async () => {
            expect((await admin.delete(path(latest))).status).toBe(204);
            const salary = await salaryOf(admin, hired.id);
            expect(salary).toEqual({
                current: usd('4000'),
                previous: null,
                changePercent: null,
                history: [{ reviewedAt: hired.startsAt, salary: usd('4000') }],
            });
        });
    });

    test('a salary set on a scheduled review counts only once the review is completed', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireAYearAgo(admin, '2000');
        const planned = await addReview(admin, hired.id, {
            status: 'SCHEDULED',
            salary: '2500',
            reviewedAt: addDays(hired.startsAt, 90),
            responsibleUserIds: [adminId],
        });
        expect((await salaryOf(admin, hired.id)).current).toEqual(usd('2000'));

        const completed = await admin.put<Review>(`/api/v1/employees/${hired.id}/reviews/${planned.id}`, {
            title: planned.title,
            reviewedAt: planned.reviewedAt,
            status: 'COMPLETED',
            salary: '2500',
            responsibleUserIds: [adminId],
            version: planned.version,
        });

        expect(completed.status).toBe(200);
        const salary = await salaryOf(admin, hired.id);
        expect(salary.current).toEqual(usd('2500'));
        expect(salary.changePercent).toBe('25.0');
    });
});
