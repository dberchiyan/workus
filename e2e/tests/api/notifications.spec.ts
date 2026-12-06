import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import {
    addAdministrator,
    type ApiError,
    type FreshAccount,
    hireEmployee,
    okBody,
} from '../../support/auth-helpers.ts';
import { addDays, nextWeekday, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';

const NOTIFICATIONS = '/api/v1/notifications';
const UNREAD = '/api/v1/notifications/unread-count';
const READ_ALL = '/api/v1/notifications/read';
const DAYS_BETWEEN_REQUESTS = 14;

interface Notification {
    id: string;
    type: string;
    createdAt: string;
    readAt: string | null;
    actor: { id: string; firstName: string; lastName: string } | null;
    subject: { type: string; id: string };
    request: {
        type: string;
        startsAt: string;
        endsAt: string;
        employee: { userId: string; firstName: string; lastName: string };
        waitingDays: number | null;
    };
}

interface NotificationPage {
    content: Notification[];
    totalElements: number;
}

interface Responsible {
    account: FreshAccount;
    client: HttpClient;
}

type SignIn = (account: { email: string; password: string }) => Promise<HttpClient>;

const notificationsOf = async (client: HttpClient, query = ''): Promise<NotificationPage> =>
    okBody(await client.get<NotificationPage>(`${NOTIFICATIONS}${query}`));

const unreadOf = async (client: HttpClient): Promise<number> =>
    okBody(await client.get<{ count: number }>(UNREAD)).count;

/** A new administrator of OSDB with a session, so their bell starts empty. */
const newResponsible = async (owner: HttpClient, signIn: SignIn): Promise<Responsible> => {
    const account = await addAdministrator(owner);
    return { account, client: await signIn(account) };
};

/** The employee asks for one weekday off; each `slot` is two weeks further, so requests never overlap. */
const askForDayOff = async (employee: HttpClient, slot: number): Promise<string> => {
    const day = nextWeekday(addDays(todayIso(), slot * DAYS_BETWEEN_REQUESTS));
    const created = okBody(
        await employee.post<{ id: string }>(
            '/api/v1/time-off/requests',
            { type: 'DAY_OFF', startsAt: day, endsAt: day },
            { idempotencyKey: true },
        ),
    );
    return created.id;
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Notifications', () => {
    test("a request reaches its responsible person's bell, never the person who asked", async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const responsible = await newResponsible(owner, httpAs);
        expect(await unreadOf(responsible.client)).toBe(0);
        const employee = await hireEmployee(owner, httpAs, [responsible.account.userId]);

        const requestId = await askForDayOff(employee.client, 0);

        expect(await unreadOf(responsible.client)).toBe(1);
        const page = await notificationsOf(responsible.client);
        expect(page.totalElements).toBe(1);
        expect(page.content[0]).toMatchObject({
            type: 'TIME_OFF_REQUESTED',
            readAt: null,
            actor: { id: employee.userId, firstName: employee.person.firstName },
            subject: { type: 'time_off_request', id: requestId },
            request: {
                type: 'DAY_OFF',
                employee: { userId: employee.userId, lastName: employee.person.lastName },
                waitingDays: null,
            },
        });
        expect(await notificationsOf(employee.client)).toEqual({ content: [], totalElements: 0 });
    });

    test('a decision reaches the employee; the deciding admin gets nothing new', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const responsible = await newResponsible(owner, httpAs);
        const employee = await hireEmployee(owner, httpAs, [responsible.account.userId]);
        const requestId = await askForDayOff(employee.client, 0);

        expect((await responsible.client.post(`/api/v1/time-off-requests/${requestId}/approval`)).status).toBe(200);

        const page = await notificationsOf(employee.client);
        expect(page.content.map((notice) => notice.type)).toEqual(['TIME_OFF_APPROVED']);
        expect(page.content[0]?.actor?.id).toBe(responsible.account.userId);
        expect(await unreadOf(employee.client)).toBe(1);
        expect((await notificationsOf(responsible.client)).content.map((notice) => notice.type)).toEqual([
            'TIME_OFF_REQUESTED',
        ]);
    });

    test('marking one read lowers the count; repeating it changes nothing', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const responsible = await newResponsible(owner, httpAs);
        const employee = await hireEmployee(owner, httpAs, [responsible.account.userId]);
        await askForDayOff(employee.client, 0);
        await askForDayOff(employee.client, 1);
        const [newest, older] = (await notificationsOf(responsible.client)).content;

        const read = await responsible.client.put<Notification>(`${NOTIFICATIONS}/${older?.id ?? ''}/read`);
        expect(read.status).toBe(200);
        expect(read.body.id).toBe(older?.id);
        expect(Date.parse(read.body.readAt ?? '')).not.toBeNaN();
        expect(await unreadOf(responsible.client)).toBe(1);

        const again = await responsible.client.put<Notification>(`${NOTIFICATIONS}/${older?.id ?? ''}/read`);
        expect(again.body.readAt).toBe(read.body.readAt);
        expect(await unreadOf(responsible.client)).toBe(1);
        const page = await notificationsOf(responsible.client);
        expect(page.content.map((notice) => [notice.id, notice.readAt])).toEqual([
            [newest?.id, null],
            [older?.id, read.body.readAt],
        ]);
    });

    test("marking all read clears the caller's bell only", async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const first = await newResponsible(owner, httpAs);
        const second = await newResponsible(owner, httpAs);
        const employee = await hireEmployee(owner, httpAs, [first.account.userId, second.account.userId]);
        await askForDayOff(employee.client, 0);
        await askForDayOff(employee.client, 1);
        expect(await unreadOf(first.client)).toBe(2);

        const cleared = await first.client.put<{ count: number }>(READ_ALL);
        expect(cleared.status).toBe(200);
        expect(cleared.body.count).toBe(0);
        expect((await notificationsOf(first.client)).content.every((notice) => notice.readAt !== null)).toBe(true);
        expect(okBody(await first.client.put<{ count: number }>(READ_ALL)).count).toBe(0);

        expect(await unreadOf(second.client)).toBe(2);
        const firstIds = (await notificationsOf(first.client)).content.map((notice) => notice.id);
        const secondIds = (await notificationsOf(second.client)).content.map((notice) => notice.id);
        expect(secondIds.filter((id) => firstIds.includes(id))).toEqual([]);
    });

    test('the list is newest first and paged', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const responsible = await newResponsible(owner, httpAs);
        const employee = await hireEmployee(owner, httpAs, [responsible.account.userId]);
        const earlier = await askForDayOff(employee.client, 0);
        const later = await askForDayOff(employee.client, 1);

        const subjects = (page: NotificationPage): string[] => page.content.map((notice) => notice.subject.id);
        expect(subjects(await notificationsOf(responsible.client))).toEqual([later, earlier]);
        const firstPage = await notificationsOf(responsible.client, '?page=0&size=1');
        expect(firstPage.totalElements).toBe(2);
        expect(subjects(firstPage)).toEqual([later]);
        expect(subjects(await notificationsOf(responsible.client, '?page=1&size=1'))).toEqual([earlier]);
        expect(subjects(await notificationsOf(responsible.client, '?sort=createdAt,asc'))).toEqual([earlier, later]);
        const badSort = await responsible.client.get<ApiError>(`${NOTIFICATIONS}?sort=type,asc`);
        expect(badSort.status).toBe(400);
        expect(badSort.body.error).toBe('INVALID_PARAMETER');
    });

    test("someone else's notification cannot be marked read", async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const responsible = await newResponsible(owner, httpAs);
        const employee = await hireEmployee(owner, httpAs, [responsible.account.userId]);
        await askForDayOff(employee.client, 0);
        const notice = (await notificationsOf(responsible.client)).content[0];
        const path = `${NOTIFICATIONS}/${notice?.id ?? ''}/read`;

        const colleague = await httpAs(ACCOUNTS.osdbAdmin);
        const sameCompany = await colleague.put<ApiError>(path);
        expect(sameCompany.status).toBe(403);
        expect(sameCompany.body.error).toBe('FORBIDDEN');
        expect((await employee.client.put<ApiError>(path)).status).toBe(403);
        const otherCompany = await httpAs(ACCOUNTS.vortexOwner);
        expect((await otherCompany.put<ApiError>(path)).status).toBe(403);
        expect(await unreadOf(responsible.client)).toBe(1);
        expect((await notificationsOf(colleague)).content.map((own) => own.id)).not.toContain(notice?.id);

        expect((await colleague.put<ApiError>(`${NOTIFICATIONS}/${randomUUID()}/read`)).status).toBe(403);
        const malformed = await colleague.put<ApiError>(`${NOTIFICATIONS}/not-a-uuid/read`);
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toBe('INVALID_PARAMETER');
    });

    test('a visitor has no bell', async ({ visitor }) => {
        for (const result of [
            await visitor.get<ApiError>(NOTIFICATIONS),
            await visitor.get<ApiError>(UNREAD),
            await visitor.put<ApiError>(READ_ALL),
            await visitor.put<ApiError>(`${NOTIFICATIONS}/${randomUUID()}/read`),
        ]) {
            expect(result.status).toBe(401);
            expect(result.body.error).toBe('UNAUTHORIZED');
        }
    });
});
