import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import {
    codeOf,
    decide,
    fieldsOf,
    hireEmployee,
    holidayDates,
    type ManagedTimeOffRequest,
    nextWorkingDay,
    notificationsAbout,
    OSDB_SECOND_ADMIN,
    type Page,
    requestTimeOffOk,
    type TimeOffRequest,
    TimeOffType,
    userIdOf,
} from '../../support/time-off-helpers.ts';

const MANAGED = '/api/v1/time-off-requests';
const HORIZON_DAYS = 60;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Decisions on time-off requests', () => {
    test('the responsible admin approves once; a repeat changes nothing and the employee is told', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [adminId]);
        const day = nextWorkingDay(todayIso(), await holidayDates(admin, todayIso(), addDays(todayIso(), 30)));
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: day,
            endsAt: day,
        });

        const approved = await decide(admin, request.id, 'approval');
        const repeat = await decide(admin, request.id, 'approval');

        expect(approved.status).toBe(200);
        expect(approved.body).toMatchObject({
            status: 'APPROVED',
            decidedBy: { id: adminId },
            decisionComment: null,
            can: { approve: false, reject: false, cancel: true },
            employee: { id: employee.employeeId, userId: employee.userId },
        });
        expect(approved.body.decidedAt).not.toBeNull();
        expect(approved.body.history.map((entry) => [entry.action, entry.actor?.id])).toEqual([
            ['CREATED', employee.userId],
            ['APPROVED', adminId],
        ]);
        expect(repeat.status).toBe(200);
        expect(repeat.body.decidedAt).toBe(approved.body.decidedAt);
        expect(repeat.body.history).toHaveLength(2);
        expect(await notificationsAbout(employee.http, request.id)).toEqual([
            expect.objectContaining({ type: 'TIME_OFF_APPROVED', actor: expect.objectContaining({ id: adminId }) }),
        ]);
        const own = await employee.http.get<Page<TimeOffRequest>>('/api/v1/time-off/requests');
        expect(own.body.content[0]).toMatchObject({ id: request.id, status: 'APPROVED', canCancel: true });
    });

    test('a rejection keeps its reason; a decided request takes no other decision', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [adminId]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const first = nextWorkingDay(today, holidays);
        const second = nextWorkingDay(first, holidays);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: first,
            endsAt: first,
        });
        const silent = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: second,
            endsAt: second,
        });

        const tooLong = await decide(admin, request.id, 'rejection', { comment: 'x'.repeat(501) });
        const rejected = await decide(admin, request.id, 'rejection', { comment: '  Release week  ' });
        const rejectedSilently = await decide(admin, silent.id, 'rejection', { comment: '   ' });

        expect(tooLong.status).toBe(400);
        expect(fieldsOf(tooLong)).toEqual(['comment']);
        expect(rejected.status).toBe(200);
        expect(rejected.body).toMatchObject({
            status: 'REJECTED',
            decisionComment: 'Release week',
            decidedBy: { id: adminId },
            can: { approve: false, reject: false, cancel: false },
        });
        expect(rejected.body.history.map((entry) => entry.action)).toEqual(['CREATED', 'REJECTED']);
        expect(rejectedSilently.body).toMatchObject({ status: 'REJECTED', decisionComment: null });
        expect((await decide(admin, request.id, 'rejection')).status).toBe(200);
        const approveRejected = await decide(admin, request.id, 'approval');
        expect(approveRejected.status).toBe(422);
        expect(codeOf(approveRejected)).toBe('BUSINESS_RULE_VIOLATION');
        expect((await decide(admin, request.id, 'cancellation')).status).toBe(422);
        expect((await notificationsAbout(employee.http, request.id)).map((notice) => notice.type)).toEqual([
            'TIME_OFF_REJECTED',
        ]);
        const own = await employee.http.get<Page<TimeOffRequest>>('/api/v1/time-off/requests');
        expect(own.body.content.find((item) => item.id === request.id)).toMatchObject({
            status: 'REJECTED',
            decisionComment: 'Release week',
        });
    });

    test('a responsible admin cancels an approved request even once started; a repeat changes nothing', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [adminId]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const endsAt = nextWorkingDay(today, holidays);
        const pendingDay = nextWorkingDay(endsAt, holidays);
        const started = await requestTimeOffOk(employee.http, { type: TimeOffType.DAY_OFF, startsAt: today, endsAt });
        const pending = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: pendingDay,
            endsAt: pendingDay,
        });
        await decide(admin, started.id, 'approval');

        const canceled = await decide(admin, started.id, 'cancellation');
        const repeat = await decide(admin, started.id, 'cancellation');
        const pendingCanceled = await decide(admin, pending.id, 'cancellation');

        expect(canceled.status).toBe(200);
        expect(canceled.body).toMatchObject({ status: 'CANCELED', can: { approve: false, cancel: false } });
        expect(canceled.body.history.map((entry) => entry.action)).toEqual(['CREATED', 'APPROVED', 'CANCELED']);
        expect(repeat.status).toBe(200);
        expect(repeat.body.history).toHaveLength(3);
        expect(pendingCanceled.body.status).toBe('CANCELED');
        expect((await decide(admin, started.id, 'approval')).status).toBe(422);
        expect((await decide(admin, started.id, 'rejection')).status).toBe(422);
        expect((await notificationsAbout(employee.http, started.id)).map((notice) => notice.type)).toEqual([
            'TIME_OFF_CANCELED',
            'TIME_OFF_APPROVED',
        ]);
    });

    test("only the request's responsible people decide", async ({ apiAs, httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const vortexOwner = await httpAs(ACCOUNTS.vortexOwner);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = nextWorkingDay(todayIso(), await holidayDates(admin, todayIso(), addDays(todayIso(), 30)));
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: day,
        });

        for (const decision of ['approval', 'rejection', 'cancellation'] as const) {
            for (const outsider of [otherAdmin, owner, employee.http, vortexOwner]) {
                const result = await decide(outsider, request.id, decision);
                expect(result.status, decision).toBe(403);
                expect(codeOf(result)).toBe('FORBIDDEN');
            }
            expect((await visitor.post(`${MANAGED}/${request.id}/${decision}`, {})).status).toBe(401);
            expect((await decide(admin, randomUUID(), decision)).status).toBe(403);
            expect((await decide(admin, 'not-a-uuid', decision)).status).toBe(400);
        }
        const unchanged = await otherAdmin.get<ManagedTimeOffRequest>(`${MANAGED}/${request.id}`);
        expect(unchanged.body).toMatchObject({
            status: 'PENDING',
            can: { approve: false, reject: false, cancel: false },
        });
        expect(unchanged.body.history).toHaveLength(1);
    });
});

test.describe('Managed request list', () => {
    test('pending and closed requests filter by status, type, responsible person and name', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const days = [nextWorkingDay(today, holidays)];
        for (let index = 1; index < 5; index += 1) {
            days.push(nextWorkingDay(days[index - 1] ?? today, holidays));
        }
        const [vacationDay = today, sickDay = today, approvedDay = today, rejectedDay = today, canceledDay = today] =
            days;
        const ask = async (type: TimeOffType, day: string): Promise<TimeOffRequest> =>
            requestTimeOffOk(employee.http, { type, startsAt: day, endsAt: day });
        const vacation = await ask(TimeOffType.VACATION, vacationDay);
        const sick = await ask(TimeOffType.SICK_DAY, sickDay);
        const approved = await ask(TimeOffType.DAY_OFF, approvedDay);
        const rejected = await ask(TimeOffType.VACATION, rejectedDay);
        const canceled = await ask(TimeOffType.DAY_OFF, canceledDay);
        await decide(admin, rejected.id, 'rejection');
        await decide(admin, approved.id, 'approval');
        await employee.http.post(`/api/v1/time-off/requests/${canceled.id}/cancel`);
        const search = encodeURIComponent(employee.lastName.split(' ').at(-1) ?? '');
        const idsOf = async (client: typeof admin, query: string): Promise<string[]> => {
            const result = await client.get<Page<ManagedTimeOffRequest>>(`${MANAGED}?search=${search}${query}`);
            expect(result.status, query).toBe(200);
            return result.body.content.map((request) => request.id);
        };

        expect(await idsOf(admin, '')).toEqual([vacation.id, sick.id]);
        expect(await idsOf(admin, '&state=PENDING&status=APPROVED')).toEqual([vacation.id, sick.id]);
        expect(await idsOf(admin, '&sort=createdAt,desc')).toEqual([sick.id, vacation.id]);
        expect(await idsOf(admin, '&type=SICK_DAY')).toEqual([sick.id]);
        expect(await idsOf(admin, '&mine=true')).toEqual([vacation.id, sick.id]);
        expect(await idsOf(otherAdmin, '&mine=true')).toEqual([]);
        expect(await idsOf(otherAdmin, '')).toEqual([vacation.id, sick.id]);
        expect(await idsOf(admin, '&state=CLOSED&sort=updatedAt,desc')).toEqual([
            canceled.id,
            approved.id,
            rejected.id,
        ]);
        expect(await idsOf(admin, '&state=CLOSED&status=REJECTED')).toEqual([rejected.id]);
        expect(await idsOf(admin, '&state=CLOSED&status=CANCELED&type=DAY_OFF')).toEqual([canceled.id]);
        expect(await idsOf(admin, '&state=CLOSED&type=SICK_DAY')).toEqual([]);

        const page = await admin.get<Page<ManagedTimeOffRequest>>(`${MANAGED}?search=${search}&size=1&page=1`);
        expect(page.body.totalElements).toBe(2);
        expect(page.body.content.map((request) => request.id)).toEqual([sick.id]);
        const first = (await admin.get<Page<ManagedTimeOffRequest>>(`${MANAGED}?search=${search}`)).body.content[0];
        expect(first).toMatchObject({
            employee: { id: employee.employeeId, firstName: employee.firstName, lastName: employee.lastName },
            can: { approve: true, reject: true, cancel: true },
            commentCount: 0,
        });
    });

    test('lists and filters refuse bad values, employees, visitors and other companies', async ({
        apiAs,
        httpAs,
        visitor,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const search = encodeURIComponent(employee.lastName.split(' ').at(-1) ?? '');
        const day = addDays(todayIso(), 14);
        await requestTimeOffOk(employee.http, { type: TimeOffType.DAY_OFF, startsAt: day, endsAt: addDays(day, 6) });

        for (const query of ['state=OPEN', 'state=CLOSED&status=PENDING', 'type=REMOTE', 'mine=yes']) {
            const result = await admin.get(`${MANAGED}?${query}`);
            expect(result.status, query).toBe(400);
            expect(codeOf(result)).toBe('VALIDATION_FAILED');
        }
        expect((await admin.get(`${MANAGED}?sort=days,asc`)).status).toBe(400);
        expect((await admin.get(`${MANAGED}?size=101`)).status).toBe(400);
        expect((await employee.http.get(MANAGED)).status).toBe(403);
        expect((await visitor.get(MANAGED)).status).toBe(401);
        const vortex = await (
            await httpAs(ACCOUNTS.vortexOwner)
        ).get<Page<ManagedTimeOffRequest>>(`${MANAGED}?search=${search}`);
        expect(vortex.status).toBe(200);
        expect(vortex.body.totalElements).toBe(0);
    });

    test('any admin reads one request with its history; others are refused', async ({ apiAs, httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
            note: 'Moving flats',
        });
        const path = `${MANAGED}/${request.id}`;

        const asOtherAdmin = await otherAdmin.get<ManagedTimeOffRequest>(path);

        expect(asOtherAdmin.status).toBe(200);
        expect(asOtherAdmin.body).toMatchObject({
            id: request.id,
            note: 'Moving flats',
            days: request.days,
            status: 'PENDING',
            can: { approve: false, reject: false, cancel: false },
            comments: [],
            commentCount: 0,
        });
        expect(asOtherAdmin.body.history.map((entry) => entry.action)).toEqual(['CREATED']);
        expect((await admin.get<ManagedTimeOffRequest>(path)).body.can).toEqual({
            approve: true,
            reject: true,
            cancel: true,
        });
        expect((await employee.http.get(path)).status).toBe(403);
        expect((await (await httpAs(ACCOUNTS.vortexOwner)).get(path)).status).toBe(404);
        expect((await admin.get(`${MANAGED}/${randomUUID()}`)).status).toBe(404);
        expect((await admin.get(`${MANAGED}/not-a-uuid`)).status).toBe(400);
        expect((await visitor.get(path)).status).toBe(401);
    });
});

test.describe('Responsible people of a pending request', () => {
    test('any admin replaces them; the history records it once and the new people are told', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const [adminId, otherAdminId, ownerId] = [
            await userIdOf(admin),
            await userIdOf(otherAdmin),
            await userIdOf(owner),
        ];
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [adminId]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        const path = `${MANAGED}/${request.id}/responsibles`;

        const replaced = await otherAdmin.put<ManagedTimeOffRequest>(path, {
            responsibleUserIds: [otherAdminId, ownerId, ownerId],
        });
        const same = await admin.put<ManagedTimeOffRequest>(path, { responsibleUserIds: [ownerId, otherAdminId] });

        expect(replaced.status).toBe(200);
        expect(replaced.body.responsibles.map((person) => person.id).sort()).toEqual([otherAdminId, ownerId].sort());
        expect(replaced.body.can).toEqual({ approve: true, reject: true, cancel: true });
        expect(replaced.body.history.map((entry) => [entry.action, entry.actor?.id])).toEqual([
            ['CREATED', employee.userId],
            ['RESPONSIBLES_CHANGED', otherAdminId],
        ]);
        expect(same.status).toBe(200);
        expect(same.body.history).toHaveLength(2);
        expect(same.body.can.approve).toBe(false);
        expect((await notificationsAbout(owner, request.id)).map((notice) => notice.type)).toEqual([
            'TIME_OFF_ASSIGNED',
        ]);
        expect(await notificationsAbout(otherAdmin, request.id)).toEqual([]);
        expect((await decide(admin, request.id, 'approval')).status).toBe(403);
        expect((await decide(owner, request.id, 'approval')).body.status).toBe('APPROVED');
        const afterDecision = await otherAdmin.put(path, { responsibleUserIds: [adminId] });
        expect(afterDecision.status).toBe(422);
        expect(codeOf(afterDecision)).toBe('BUSINESS_RULE_VIOLATION');
    });

    test('only 1–10 admins or owners of the company; employees and other companies are refused', async ({
        apiAs,
        httpAs,
        visitor,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const vortexOwner = await httpAs(ACCOUNTS.vortexOwner);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        const path = `${MANAGED}/${request.id}/responsibles`;
        const elevenIds = Array.from({ length: 11 }, () => randomUUID());

        const none = await admin.put(path, { responsibleUserIds: [] });
        const tooMany = await admin.put(path, { responsibleUserIds: elevenIds });
        const anEmployee = await admin.put(path, { responsibleUserIds: [employee.userId] });
        const foreignAdmin = await admin.put(path, { responsibleUserIds: [await userIdOf(vortexOwner)] });

        expect(none.status).toBe(400);
        expect(fieldsOf(none)).toEqual(['responsibleUserIds']);
        expect(tooMany.status).toBe(400);
        expect(fieldsOf(tooMany)).toEqual(['responsibleUserIds']);
        expect(anEmployee.status).toBe(422);
        expect(fieldsOf(anEmployee)).toEqual(['responsibleUserIds']);
        expect(foreignAdmin.status).toBe(422);
        expect((await employee.http.put(path, { responsibleUserIds: [employee.userId] })).status).toBe(403);
        expect((await vortexOwner.put(path, { responsibleUserIds: [await userIdOf(vortexOwner)] })).status).toBe(404);
        expect((await visitor.put(path, { responsibleUserIds: [employee.userId] })).status).toBe(401);
        expect((await admin.get<ManagedTimeOffRequest>(`${MANAGED}/${request.id}`)).body.history).toHaveLength(1);
    });
});
