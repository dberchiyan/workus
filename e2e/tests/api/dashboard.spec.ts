import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import {
    addReview,
    type ErrorBody,
    hireEmployee,
    type Person,
    type Review,
    userIdOf,
} from '../../support/review-helpers.ts';

const DOMAIN = 'osdb.io';
const DAY_MS = 86_400_000;

interface AdminDashboard {
    today: string;
    pendingRequests: { count: number; oldestCreatedAt: string | null };
    outToday: { count: number; people: Person[]; laterThisWeek: number };
    reviewsDue: { upcoming: number; overdue: number };
    movements: {
        joining: number;
        leaving: number;
        next: { kind: 'JOINING' | 'LEAVING'; movedAt: string; employeeId: string; person: Person } | null;
    };
}

interface EventEmployee {
    id: string;
    userId: string;
    firstName: string;
    lastName: string;
    positionTitle: string;
}

interface EventList<T> {
    content: (T & { employee: EventEmployee })[];
    totalElements: number;
}

interface DashboardRequest {
    id: string;
    type: string;
    status: string;
    startsAt: string;
    endsAt: string;
    days: number;
    createdAt: string;
}

interface DashboardReview {
    id: string;
    title: string;
    reviewedAt: string;
    status: string;
}

interface DashboardBirthday {
    month: number;
    day: number;
}

const dashboard = async (admin: HttpClient): Promise<AdminDashboard> =>
    (await admin.get<AdminDashboard>('/api/v1/dashboard/admin')).body;

const query = (params: Record<string, string | number>): string =>
    new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString();

const reviewsOn = async (
    admin: HttpClient,
    params: Record<string, string | number>,
): Promise<EventList<DashboardReview>> =>
    (await admin.get<EventList<DashboardReview>>(`/api/v1/dashboard/admin/reviews?${query(params)}`)).body;

const birthdaysOn = async (
    admin: HttpClient,
    params: Record<string, string | number>,
): Promise<EventList<DashboardBirthday>> =>
    (await admin.get<EventList<DashboardBirthday>>(`/api/v1/dashboard/admin/birthdays?${query(params)}`)).body;

/** The UTC day as the instant range the dashboard sends for "made today". */
const todayInstants = (): { from: string; to: string } => {
    const from = `${todayIso()}T00:00:00.000Z`;
    return { from, to: new Date(Date.parse(from) + DAY_MS).toISOString() };
};

const hasLeapDay = (year: number): boolean => new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;

/** The next February (after this year) that has, or has not, a 29th. */
const nextFebruary = (isLeap: boolean): string => {
    let year = new Date().getUTCFullYear() + 1;
    while (hasLeapDay(year) !== isLeap) {
        year += 1;
    }
    return `${year}-02`;
};

const editBody = (review: Review, adminId: string, changes: Record<string, unknown>): Record<string, unknown> => ({
    title: review.title,
    reviewedAt: review.reviewedAt,
    status: review.status,
    responsibleUserIds: [adminId],
    version: review.version,
    ...changes,
});

test.describe('Dashboard API', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('reviews due count scheduled reviews of the next 30 days and the overdue ones', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const today = todayIso();
        const hired = await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, -10) });
        const add = async (reviewedAt: string, status: Review['status'] = 'SCHEDULED'): Promise<Review> =>
            addReview(admin, hired.id, {
                reviewedAt,
                status,
                responsibleUserIds: [adminId],
                ...(status === 'COMPLETED' ? { salary: '4100' } : {}),
            });
        const before = (await dashboard(admin)).reviewsDue;

        await add(today);
        const lastDay = await add(addDays(today, 30));
        await add(addDays(today, 31));
        const overdue = await add(addDays(today, -1));
        await add(addDays(today, 5), 'COMPLETED');
        await add(addDays(today, 6), 'CANCELED');

        expect((await dashboard(admin)).reviewsDue).toEqual({
            upcoming: before.upcoming + 2,
            overdue: before.overdue + 1,
        });

        const path = (review: Review): string => `/api/v1/employees/${hired.id}/reviews/${review.id}`;
        const completed = await admin.put(
            path(lastDay),
            editBody(lastDay, adminId, { status: 'COMPLETED', salary: '4200' }),
        );
        expect(completed.status).toBe(200);
        expect((await admin.delete(path(overdue))).status).toBe(204);

        expect((await dashboard(admin)).reviewsDue).toEqual({
            upcoming: before.upcoming + 1,
            overdue: before.overdue,
        });
    });

    test('people joining or leaving within 30 days are counted and the soonest is named', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const today = todayIso();
        const before = (await dashboard(admin)).movements;

        const tomorrow = await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, 1) });
        await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, 30) });
        await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, 31) });
        await hireEmployee(admin, DOMAIN, { startsAt: today });

        const joined = (await dashboard(admin)).movements;
        expect(joined.joining).toBe(before.joining + 2);
        expect(joined.leaving).toBe(before.leaving);
        expect(joined.next).toEqual({
            kind: 'JOINING',
            movedAt: addDays(today, 1),
            employeeId: tomorrow.id,
            person: { id: tomorrow.userId, firstName: tomorrow.firstName, lastName: tomorrow.lastName },
        });

        const leaver = await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, -100) });
        const profilePath = `/api/v1/employees/${leaver.id}`;
        const { body: profile } = await admin.get<{ version: number }>(profilePath);
        const terminated = await admin.put(`${profilePath}/termination`, {
            terminatedAt: addDays(today, 10),
            reason: 'END_OF_CONTRACT',
            version: profile.version,
        });
        expect(terminated.status).toBe(204);
        expect((await dashboard(admin)).movements.leaving).toBe(before.leaving + 1);

        const canceled = await admin.delete(`${profilePath}/termination`, { version: profile.version + 1 });
        expect(canceled.status).toBe(204);
        expect((await dashboard(admin)).movements.leaving).toBe(before.leaving);
    });

    /** The out-today preview holds the first few people by name, so the new person is named to sort first. */
    test('a pending request counts until approved, then its person is out today', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const today = todayIso();
        const hired = await hireEmployee(admin, DOMAIN, {
            firstName: 'Aaron',
            startsAt: addDays(today, -14),
            responsibleUserIds: [adminId],
        });
        const employee = await httpAs({ email: hired.email, password: hired.temporaryPassword });
        const before = await dashboard(admin);

        const asked = await employee.post<{ id: string; createdAt: string }>(
            '/api/v1/time-off/requests',
            { type: 'DAY_OFF', startsAt: addDays(today, -3), endsAt: addDays(today, 3) },
            { idempotencyKey: true },
        );
        expect(asked.status).toBe(200);

        const pending = await dashboard(admin);
        expect(pending.today).toBe(today);
        expect(pending.pendingRequests.count).toBe(before.pendingRequests.count + 1);
        expect(Date.parse(pending.pendingRequests.oldestCreatedAt ?? '')).toBeLessThanOrEqual(
            Date.parse(asked.body.createdAt),
        );
        expect(pending.outToday.count).toBe(before.outToday.count);

        const approved = await admin.post(`/api/v1/time-off-requests/${asked.body.id}/approval`);
        expect(approved.status).toBe(200);

        const after = await dashboard(admin);
        expect(after.pendingRequests.count).toBe(before.pendingRequests.count);
        expect(after.outToday.count).toBe(before.outToday.count + 1);
        expect(after.outToday.people).toContainEqual({
            id: hired.userId,
            firstName: hired.firstName,
            lastName: hired.lastName,
        });
    });

    test('requests made today are listed newest first, a page at a time', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const today = todayIso();
        const hired = await hireEmployee(admin, DOMAIN, {
            startsAt: addDays(today, -14),
            responsibleUserIds: [adminId],
        });
        const employee = await httpAs({ email: hired.email, password: hired.temporaryPassword });
        const ask = async (startsAt: string): Promise<string> =>
            (
                await employee.post<{ id: string }>(
                    '/api/v1/time-off/requests',
                    { type: 'DAY_OFF', startsAt, endsAt: addDays(startsAt, 6) },
                    { idempotencyKey: true },
                )
            ).body.id;
        const first = await ask(addDays(today, 40));
        const second = await ask(addDays(today, 50));
        const range = todayInstants();

        const page0 = (
            await admin.get<EventList<DashboardRequest>>(
                `/api/v1/dashboard/admin/requests?${query({ ...range, page: 0, size: 1 })}`,
            )
        ).body;
        const page1 = (
            await admin.get<EventList<DashboardRequest>>(
                `/api/v1/dashboard/admin/requests?${query({ ...range, page: 1, size: 1 })}`,
            )
        ).body;

        expect(page0.content).toHaveLength(1);
        expect(page0.content[0]).toMatchObject({
            id: second,
            type: 'DAY_OFF',
            status: 'PENDING',
            startsAt: addDays(today, 50),
            endsAt: addDays(today, 56),
            days: 5,
            employee: { id: hired.id, userId: hired.userId, firstName: hired.firstName, lastName: hired.lastName },
        });
        expect(page1.content[0]?.id).toBe(first);
        expect(page1.totalElements).toBe(page0.totalElements);
        expect(page0.totalElements).toBeGreaterThanOrEqual(2);

        const yesterday = {
            from: new Date(Date.parse(range.from) - DAY_MS).toISOString(),
            to: range.from,
        };
        const earlier = (
            await admin.get<EventList<DashboardRequest>>(
                `/api/v1/dashboard/admin/requests?${query({ ...yesterday, size: 100 })}`,
            )
        ).body;
        expect(earlier.content.map((request) => request.id)).not.toContain(first);
    });

    test('a request range must be a forward span of at most a day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const { from, to } = todayInstants();
        const ranges = [
            { from: to, to: from },
            { from, to: from },
            { from, to: new Date(Date.parse(from) + 27 * 3_600_000).toISOString() },
            { from: todayIso(), to },
            { from },
        ];

        for (const range of ranges) {
            const result = await admin.get<ErrorBody>(`/api/v1/dashboard/admin/requests?${query(range)}`);
            expect(result.status, JSON.stringify(range)).toBe(400);
            expect(result.body.error, JSON.stringify(range)).toBe('VALIDATION_FAILED');
        }
        const offset = await admin.get(
            `/api/v1/dashboard/admin/requests?${query({ from: `${todayIso()}T02:00:00+02:00`, to })}`,
        );
        expect(offset.status).toBe(200);
    });

    test('dated reviews list scheduled and completed regular reviews of a day or a month', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const month = addDays(todayIso(), 800).slice(0, 7);
        const day = `${month}-12`;
        const ada = await hireEmployee(admin, DOMAIN, { firstName: 'Ada' });
        const zed = await hireEmployee(admin, DOMAIN, { firstName: 'Zed' });
        const late = await hireEmployee(admin, DOMAIN, { firstName: 'Bea', startsAt: `${month}-20` });
        const scheduled = await addReview(admin, zed.id, { reviewedAt: day, responsibleUserIds: [adminId] });
        const completed = await addReview(admin, ada.id, {
            reviewedAt: day,
            status: 'COMPLETED',
            salary: '5000',
            responsibleUserIds: [adminId],
        });
        await addReview(admin, ada.id, { reviewedAt: day, status: 'CANCELED', responsibleUserIds: [adminId] });
        const later = await addReview(admin, zed.id, { reviewedAt: `${month}-25`, responsibleUserIds: [adminId] });

        const onDay = await reviewsOn(admin, { from: day, to: day });
        expect(onDay.totalElements).toBe(2);
        expect(onDay.content).toEqual([
            {
                id: completed.id,
                title: completed.title,
                reviewedAt: day,
                status: 'COMPLETED',
                employee: expect.objectContaining({ id: ada.id, userId: ada.userId, firstName: 'Ada' }),
            },
            {
                id: scheduled.id,
                title: scheduled.title,
                reviewedAt: day,
                status: 'SCHEDULED',
                employee: expect.objectContaining({ id: zed.id, firstName: 'Zed' }),
            },
        ]);

        const wholeMonth = await reviewsOn(admin, { from: `${month}-01`, to: `${month}-28`, page: 1, size: 2 });
        expect(wholeMonth.totalElements).toBe(3);
        expect(wholeMonth.content.map((review) => review.id)).toEqual([later.id]);
        expect(wholeMonth.content.map((review) => review.employee.id)).not.toContain(late.id);
    });

    test('a review or birthday range stays within one month', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const month = todayIso().slice(0, 7);
        const nextMonth = addDays(`${month}-28`, 7).slice(0, 7);
        const ranges = [
            { from: `${month}-10`, to: `${month}-09` },
            { from: `${month}-28`, to: `${nextMonth}-01` },
            { from: `${month}-01`, to: `${month}-32` },
            { from: `${month}-01` },
        ];

        for (const path of ['reviews', 'birthdays']) {
            for (const range of ranges) {
                const result = await admin.get<ErrorBody>(`/api/v1/dashboard/admin/${path}?${query(range)}`);
                expect(result.status, `${path} ${JSON.stringify(range)}`).toBe(400);
                expect(result.body.error, `${path} ${JSON.stringify(range)}`).toBe('VALIDATION_FAILED');
            }
        }
    });

    test('birthdays show day and month of people employed on that day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const today = todayIso();
        const month = addDays(`${today.slice(0, 7)}-28`, 7).slice(0, 7);
        const day = `${month}-15`;
        const bornAt = `1990-${month.slice(5)}-15`;
        const before = await birthdaysOn(admin, { from: day, to: day, size: 100 });

        const abel = await hireEmployee(admin, DOMAIN, { firstName: 'Abel', bornAt });
        const zora = await hireEmployee(admin, DOMAIN, { firstName: 'Zora', bornAt });
        const notYet = await hireEmployee(admin, DOMAIN, { startsAt: addDays(day, 1), bornAt });
        const gone = await hireEmployee(admin, DOMAIN, { startsAt: addDays(today, -60), bornAt });
        const { body: profile } = await admin.get<{ version: number }>(`/api/v1/employees/${gone.id}`);
        const terminated = await admin.put(`/api/v1/employees/${gone.id}/termination`, {
            terminatedAt: addDays(today, -1),
            reason: 'RESIGNATION',
            version: profile.version,
        });
        expect(terminated.status).toBe(204);

        const after = await birthdaysOn(admin, { from: day, to: day, size: 100 });
        expect(after.totalElements).toBe(before.totalElements + 2);
        const ids = after.content.map((birthday) => birthday.employee.id);
        expect(ids).toEqual(expect.arrayContaining([abel.id, zora.id]));
        expect(ids).not.toContain(notYet.id);
        expect(ids).not.toContain(gone.id);
        expect(ids.indexOf(abel.id)).toBeLessThan(ids.indexOf(zora.id));
        expect(after.content.find((birthday) => birthday.employee.id === abel.id)).toEqual({
            month: Number(month.slice(5)),
            day: 15,
            employee: expect.objectContaining({ id: abel.id, userId: abel.userId, firstName: 'Abel' }),
        });

        const paged = await birthdaysOn(admin, { from: day, to: day, page: after.totalElements - 1, size: 1 });
        expect(paged.content).toHaveLength(1);
        expect(paged.totalElements).toBe(after.totalElements);
        expect(paged.content[0]?.employee.id).toBe(ids.at(-1));
    });

    test('a 29 February birthday is shown on the 28th when the year has no 29th', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const short = nextFebruary(false);
        const leap = nextFebruary(true);
        const leapling = await hireEmployee(admin, DOMAIN, { bornAt: '1992-02-29' });

        const shortYear = await birthdaysOn(admin, { from: `${short}-28`, to: `${short}-28`, size: 100 });
        const leapYear = await birthdaysOn(admin, { from: `${leap}-28`, to: `${leap}-28`, size: 100 });
        const leapDay = await birthdaysOn(admin, { from: `${leap}-29`, to: `${leap}-29`, size: 100 });

        expect(shortYear.content.find((birthday) => birthday.employee.id === leapling.id)).toMatchObject({
            month: 2,
            day: 29,
        });
        expect(leapYear.content.map((birthday) => birthday.employee.id)).not.toContain(leapling.id);
        expect(leapDay.content.map((birthday) => birthday.employee.id)).toContain(leapling.id);
    });

    test('only admins see the dashboard, and only their own company', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const vortex = await httpAs(ACCOUNTS.vortexOwner);
        const day = `${addDays(todayIso(), 900).slice(0, 7)}-10`;
        const hired = await hireEmployee(admin, DOMAIN, { bornAt: `1991-${day.slice(5)}` });
        await addReview(admin, hired.id, { reviewedAt: day, responsibleUserIds: [adminId] });
        const paths = [
            '/api/v1/dashboard/admin',
            `/api/v1/dashboard/admin/requests?${query(todayInstants())}`,
            `/api/v1/dashboard/admin/reviews?${query({ from: day, to: day })}`,
            `/api/v1/dashboard/admin/birthdays?${query({ from: day, to: day })}`,
        ];

        for (const path of paths) {
            const anonymous = await visitor.get<ErrorBody>(path);
            expect(anonymous.status, path).toBe(401);
            const refused = await employee.get<ErrorBody>(path);
            expect(refused.status, path).toBe(403);
            expect(refused.body.error, path).toBe('FORBIDDEN');
        }

        expect((await reviewsOn(admin, { from: day, to: day })).content.map((review) => review.employee.id)).toContain(
            hired.id,
        );
        const foreignReviews = await reviewsOn(vortex, { from: day, to: day });
        expect(foreignReviews.content.map((review) => review.employee.id)).not.toContain(hired.id);
        const foreignBirthdays = await birthdaysOn(vortex, { from: day, to: day, size: 100 });
        expect(foreignBirthdays.content.map((birthday) => birthday.employee.id)).not.toContain(hired.id);
        const vortexDashboard = await vortex.get<AdminDashboard>('/api/v1/dashboard/admin');
        expect(vortexDashboard.status).toBe(200);
        expect(vortexDashboard.body.today).toBe(todayIso());
    });
});
