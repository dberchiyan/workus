import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import {
    addMonths,
    codeOf,
    decide,
    endAfterWorkingDays,
    fieldsOf,
    hireEmployee,
    holidayDates,
    type LeaveBalance,
    nextSaturday,
    nextWorkingDay,
    notificationsAbout,
    OSDB_SECOND_ADMIN,
    ownBalance,
    type Page,
    requestTimeOff,
    requestTimeOffOk,
    type TimeOffRequest,
    TimeOffType,
    userIdOf,
    workingDaysBetween,
} from '../../support/time-off-helpers.ts';

const REQUESTS = '/api/v1/time-off/requests';
const HORIZON_DAYS = 120;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Own time-off requests', () => {
    test('a vacation counts working days without weekends and holidays and tells both responsible admins', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const secondAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const responsibleIds = [await userIdOf(admin), await userIdOf(secondAdmin)];
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, responsibleIds);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const startsAt = nextWorkingDay(today, holidays);
        const endsAt = addDays(startsAt, 8);

        const created = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt,
            endsAt,
            note: '  Family trip  ',
        });

        expect(created.status).toBe(200);
        expect(created.body).toMatchObject({
            type: 'VACATION',
            startsAt,
            endsAt,
            days: workingDaysBetween(startsAt, endsAt, holidays),
            status: 'PENDING',
            note: 'Family trip',
            decisionComment: null,
            decidedBy: null,
            canCancel: true,
            commentCount: 0,
            comments: [],
        });
        expect(created.body.responsibles.map((person) => person.id).sort()).toEqual([...responsibleIds].sort());
        expect(created.body.history).toEqual([
            expect.objectContaining({ action: 'CREATED', actor: expect.objectContaining({ id: employee.userId }) }),
        ]);
        for (const responsible of [admin, secondAdmin]) {
            expect(await notificationsAbout(responsible, created.body.id)).toEqual([
                expect.objectContaining({
                    type: 'TIME_OFF_REQUESTED',
                    readAt: null,
                    actor: expect.objectContaining({ id: employee.userId }),
                    request: expect.objectContaining({ type: 'VACATION', startsAt, endsAt }),
                }),
            ]);
        }
        expect(await notificationsAbout(employee.http, created.body.id)).toEqual([]);
    });

    test('a sick day and an unlimited stretch of days off are accepted', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const sickDay = nextWorkingDay(today, holidays);
        const daysOffStart = nextWorkingDay(sickDay, holidays);
        const daysOffEnd = endAfterWorkingDays(daysOffStart, 25, holidays);

        const sick = await requestTimeOff(employee.http, {
            type: TimeOffType.SICK_DAY,
            startsAt: sickDay,
            endsAt: sickDay,
        });
        const daysOff = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: daysOffStart,
            endsAt: daysOffEnd,
        });

        expect(sick.status).toBe(200);
        expect(sick.body).toMatchObject({ type: 'SICK_DAY', days: 1, status: 'PENDING' });
        expect(daysOff.status).toBe(200);
        expect(daysOff.body).toMatchObject({ type: 'DAY_OFF', days: 25, status: 'PENDING' });
        expect(await ownBalance(employee.http, TimeOffType.DAY_OFF)).toMatchObject({
            allowance: null,
            used: 0,
            pending: 25,
            available: null,
        });
        expect(await ownBalance(employee.http, TimeOffType.SICK_DAY)).toMatchObject({
            allowance: 5,
            pending: 1,
            available: 4,
        });
    });

    test('a period with no working day is refused', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const saturday = nextSaturday(todayIso());

        const weekend = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: saturday,
            endsAt: addDays(saturday, 1),
        });

        expect(weekend.status).toBe(422);
        expect(codeOf(weekend)).toBe('BUSINESS_RULE_VIOLATION');
        expect(fieldsOf(weekend)).toEqual(['endsAt']);
        expect((await employee.http.get<Page<TimeOffRequest>>(REQUESTS)).body.totalElements).toBe(0);
    });

    test('invalid requests name their field', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const start = addDays(todayIso(), 7);
        const cases = [
            { body: { type: 'VACATION', startsAt: start, endsAt: addDays(start, -1) }, field: 'endsAt' },
            { body: { type: 'VACATION', startsAt: start, endsAt: addDays(start, 60) }, field: 'endsAt' },
            { body: { type: 'HOLIDAY', startsAt: start, endsAt: start }, field: 'type' },
            { body: { type: 'VACATION', startsAt: '2026-02-30', endsAt: start }, field: 'startsAt' },
            { body: { type: 'VACATION', startsAt: start, endsAt: start, note: 'x'.repeat(501) }, field: 'note' },
        ];

        for (const { body, field } of cases) {
            const result = await employee.http.post(REQUESTS, body, { idempotencyKey: true });
            expect(result.status, JSON.stringify(body)).toBe(400);
            expect(codeOf(result)).toBe('VALIDATION_FAILED');
            expect(fieldsOf(result)).toContain(field);
        }
        const longest = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: start,
            endsAt: addDays(start, 59),
            note: 'x'.repeat(500),
        });
        expect(longest.status).toBe(200);
    });

    test('a request outside the employment is refused', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const lastWorkingDay = nextWorkingDay(nextWorkingDay(today, holidays), holidays);
        const terminatedAt = addDays(lastWorkingDay, 1);
        const profile = await admin.get<{ version: number }>(`/api/v1/employees/${employee.employeeId}`);
        const termination = await admin.put(`/api/v1/employees/${employee.employeeId}/termination`, {
            terminatedAt,
            reason: 'RESIGNATION',
            version: profile.body.version,
        });
        expect(termination.status).toBe(204);

        const beforeStart = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: addDays(today, -1),
            endsAt: lastWorkingDay,
        });
        const afterTermination = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: lastWorkingDay,
            endsAt: terminatedAt,
        });
        const lastDays = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: lastWorkingDay,
            endsAt: lastWorkingDay,
        });

        expect(beforeStart.status).toBe(422);
        expect(fieldsOf(beforeStart)).toEqual(['startsAt']);
        expect(afterTermination.status).toBe(422);
        expect(fieldsOf(afterTermination)).toEqual(['endsAt']);
        expect(lastDays.status).toBe(200);
    });

    test('a request overlapping a held one is refused; a canceled or rejected one frees the days', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const first = nextWorkingDay(today, holidays);
        const second = nextWorkingDay(first, holidays);
        const third = nextWorkingDay(second, holidays);
        const held = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: first,
            endsAt: second,
        });
        const approvedLater = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: third,
            endsAt: third,
        });
        expect((await decide(admin, approvedLater.id, 'approval')).status).toBe(200);

        const overPending = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: second,
            endsAt: third,
        });
        const overApproved = await requestTimeOff(employee.http, {
            type: TimeOffType.SICK_DAY,
            startsAt: third,
            endsAt: third,
        });
        expect(overPending.status).toBe(422);
        expect(fieldsOf(overPending)).toEqual(['startsAt']);
        expect(overApproved.status).toBe(422);

        expect((await employee.http.post(`${REQUESTS}/${held.id}/cancel`)).status).toBe(200);
        const afterCancel = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: first,
            endsAt: second,
        });
        expect(afterCancel.status).toBe(200);
        expect((await decide(admin, afterCancel.body.id, 'rejection')).status).toBe(200);
        const afterReject = await requestTimeOff(employee.http, {
            type: TimeOffType.SICK_DAY,
            startsAt: second,
            endsAt: second,
        });
        expect(afterReject.status).toBe(200);
    });

    test('vacation and sick days stop at their allowance, counting pending days', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const vacationStart = nextWorkingDay(today, holidays);
        const vacationEnd = endAfterWorkingDays(vacationStart, 10, holidays);
        const sickStart = nextWorkingDay(vacationEnd, holidays);
        const sickEnd = endAfterWorkingDays(sickStart, 5, holidays);
        const afterSick = nextWorkingDay(sickEnd, holidays);

        const tooLong = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: vacationStart,
            endsAt: endAfterWorkingDays(vacationStart, 11, holidays),
        });
        expect(tooLong.status).toBe(422);
        expect(codeOf(tooLong)).toBe('BUSINESS_RULE_VIOLATION');
        expect(fieldsOf(tooLong)).toEqual(['endsAt']);

        const wholeVacation = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: vacationStart,
            endsAt: vacationEnd,
        });
        expect(wholeVacation.status).toBe(200);
        expect(wholeVacation.body.days).toBe(10);
        const oneMore = await requestTimeOff(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: afterSick,
            endsAt: afterSick,
        });
        expect(oneMore.status).toBe(422);

        const sick = await requestTimeOff(employee.http, {
            type: TimeOffType.SICK_DAY,
            startsAt: sickStart,
            endsAt: sickEnd,
        });
        expect(sick.status).toBe(200);
        const sixthSickDay = await requestTimeOff(employee.http, {
            type: TimeOffType.SICK_DAY,
            startsAt: afterSick,
            endsAt: afterSick,
        });
        expect(sixthSickDay.status).toBe(422);
        expect(fieldsOf(sixthSickDay)).toEqual(['endsAt']);
        const dayOff = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: afterSick,
            endsAt: afterSick,
        });
        expect(dayOff.status).toBe(200);
    });

    test('an employee without a responsible person cannot ask', async ({ apiAs, httpAs }) => {
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, []);
        const day = addDays(todayIso(), 14);

        const result = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });

        expect(result.status).toBe(422);
        expect(codeOf(result)).toBe('BUSINESS_RULE_VIOLATION');
    });

    test('a retry with the same key creates one request; a missing key is refused', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 21);
        const body = { type: TimeOffType.DAY_OFF, startsAt: day, endsAt: addDays(day, 6) };
        const key = randomUUID();

        const first = await requestTimeOff(employee.http, body, key);
        const retry = await requestTimeOff(employee.http, body, key);
        const withoutKey = await employee.http.post(REQUESTS, body);

        expect(first.status).toBe(200);
        expect(retry.status).toBe(200);
        expect(retry.body.id).toBe(first.body.id);
        expect(withoutKey.status).toBe(400);
        expect(codeOf(withoutKey)).toBe('INVALID_PARAMETER');
        expect((await employee.http.get<Page<TimeOffRequest>>(REQUESTS)).body.totalElements).toBe(1);
        expect(await notificationsAbout(admin, first.body.id)).toHaveLength(1);
    });

    test('an admin has no own time off and a visitor is refused', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const day = addDays(todayIso(), 14);
        const body = { type: TimeOffType.DAY_OFF, startsAt: day, endsAt: addDays(day, 6) };

        expect((await admin.get(REQUESTS)).status).toBe(404);
        expect((await admin.get('/api/v1/time-off/balances')).status).toBe(404);
        expect((await requestTimeOff(admin, body)).status).toBe(404);
        expect((await visitor.get(REQUESTS)).status).toBe(401);
        expect((await visitor.get('/api/v1/time-off/balances')).status).toBe(401);
        expect((await visitor.post(REQUESTS, body, { idempotencyKey: true })).status).toBe(401);
        expect((await visitor.post(`${REQUESTS}/${randomUUID()}/cancel`)).status).toBe(401);
    });
});

test.describe('Leave balances', () => {
    test('pending and approved days of the cycle count; rejected and canceled ones do not', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const firstStart = nextWorkingDay(today, holidays);
        const firstEnd = endAfterWorkingDays(firstStart, 3, holidays);
        const secondStart = nextWorkingDay(firstEnd, holidays);
        const secondEnd = endAfterWorkingDays(secondStart, 2, holidays);
        const vacation = (used: number, pending: number): LeaveBalance => ({
            type: 'VACATION',
            cycleStartsAt: today,
            cycleEndsAt: addDays(addMonths(today, 6), -1),
            allowance: 10,
            used,
            pending,
            available: 10 - used - pending,
        });

        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(0, 0));
        expect(await ownBalance(employee.http, TimeOffType.SICK_DAY)).toEqual({
            type: 'SICK_DAY',
            cycleStartsAt: today,
            cycleEndsAt: addDays(addMonths(today, 12), -1),
            allowance: 5,
            used: 0,
            pending: 0,
            available: 5,
        });

        const first = await requestTimeOffOk(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: firstStart,
            endsAt: firstEnd,
        });
        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(0, 3));
        await decide(admin, first.id, 'approval');
        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(3, 0));

        const second = await requestTimeOffOk(employee.http, {
            type: TimeOffType.VACATION,
            startsAt: secondStart,
            endsAt: secondEnd,
        });
        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(3, 2));
        await decide(admin, second.id, 'rejection');
        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(3, 0));

        expect((await employee.http.post(`${REQUESTS}/${first.id}/cancel`)).status).toBe(200);
        expect(await ownBalance(employee.http, TimeOffType.VACATION)).toEqual(vacation(0, 0));
    });

    test("an admin reads an employee's balances; others are refused", async ({ apiAs, httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const sickDay = nextWorkingDay(today, holidays);
        await requestTimeOffOk(employee.http, { type: TimeOffType.SICK_DAY, startsAt: sickDay, endsAt: sickDay });
        const path = `/api/v1/employees/${employee.employeeId}/time-off/balances`;

        const asAdmin = await admin.get<{ content: LeaveBalance[] }>(path);
        const own = await employee.http.get<{ content: LeaveBalance[] }>('/api/v1/time-off/balances');

        expect(asAdmin.status).toBe(200);
        expect(asAdmin.body.content.map((balance) => balance.type)).toEqual(['VACATION', 'SICK_DAY', 'DAY_OFF']);
        expect(asAdmin.body).toEqual(own.body);
        expect(asAdmin.body.content.find((balance) => balance.type === 'SICK_DAY')).toMatchObject({
            pending: 1,
            available: 4,
        });
        expect((await employee.http.get(path)).status).toBe(403);
        expect((await (await httpAs(ACCOUNTS.vortexOwner)).get(path)).status).toBe(404);
        expect((await admin.get(`/api/v1/employees/${randomUUID()}/time-off/balances`)).status).toBe(404);
        expect((await admin.get('/api/v1/employees/not-a-uuid/time-off/balances')).status).toBe(400);
        expect((await visitor.get(path)).status).toBe(401);
    });
});

test.describe('Own request list', () => {
    test('newest first; changedSince keeps pending ones and those changed since the instant', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const first = nextWorkingDay(today, holidays);
        const second = nextWorkingDay(first, holidays);
        const third = nextWorkingDay(second, holidays);
        const approved = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: first,
            endsAt: first,
        });
        await decide(admin, approved.id, 'approval');
        const pending = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: second,
            endsAt: second,
        });
        const canceled = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: third,
            endsAt: third,
        });
        await employee.http.post(`${REQUESTS}/${canceled.id}/cancel`);
        const afterEverything = new Date(Date.now() + 1).toISOString();
        const idsOf = async (query: string): Promise<string[]> =>
            (await employee.http.get<Page<TimeOffRequest>>(`${REQUESTS}${query}`)).body.content.map(
                (request) => request.id,
            );

        expect(await idsOf('')).toEqual([canceled.id, pending.id, approved.id]);
        expect(await idsOf(`?changedSince=${today}T00:00:00Z`)).toEqual([canceled.id, pending.id, approved.id]);
        expect(await idsOf(`?changedSince=${encodeURIComponent(afterEverything)}`)).toEqual([pending.id]);
        expect(await idsOf('?size=1&page=1')).toEqual([pending.id]);

        const comment = await admin.post(
            `/api/v1/time-off-requests/${approved.id}/comments`,
            { body: 'Enjoy the day' },
            { idempotencyKey: true },
        );
        expect(comment.status).toBe(200);
        expect(await idsOf(`?changedSince=${encodeURIComponent(afterEverything)}`)).toEqual([pending.id, approved.id]);
        expect((await employee.http.get(`${REQUESTS}?changedSince=yesterday`)).status).toBe(400);
    });
});

test.describe('Cancel own request', () => {
    test('a pending request is canceled once; a repeat changes nothing and the responsible admin is told', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = nextWorkingDay(todayIso(), await holidayDates(admin, todayIso(), addDays(todayIso(), 30)));
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: day,
        });

        const canceled = await employee.http.post<TimeOffRequest>(`${REQUESTS}/${request.id}/cancel`);
        const repeat = await employee.http.post<TimeOffRequest>(`${REQUESTS}/${request.id}/cancel`);

        expect(canceled.status).toBe(200);
        expect(canceled.body).toMatchObject({ status: 'CANCELED', canCancel: false });
        expect(canceled.body.history.map((entry) => entry.action)).toEqual(['CREATED', 'CANCELED']);
        expect(repeat.status).toBe(200);
        expect(repeat.body.status).toBe('CANCELED');
        expect(repeat.body.history.map((entry) => entry.action)).toEqual(['CREATED', 'CANCELED']);
        expect((await notificationsAbout(admin, request.id)).map((notice) => notice.type)).toEqual([
            'TIME_OFF_WITHDRAWN',
            'TIME_OFF_REQUESTED',
        ]);
        expect((await decide(admin, request.id, 'approval')).status).toBe(422);
    });

    test('an approved request can be canceled before it starts, not once started or after a rejection', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, HORIZON_DAYS));
        const firstWorkingDay = nextWorkingDay(today, holidays);
        const later = nextWorkingDay(firstWorkingDay, holidays);
        const rejectedDay = nextWorkingDay(later, holidays);
        const started = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: today,
            endsAt: firstWorkingDay,
        });
        const upcoming = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: later,
            endsAt: later,
        });
        const rejected = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: rejectedDay,
            endsAt: rejectedDay,
        });
        await decide(admin, started.id, 'approval');
        await decide(admin, upcoming.id, 'approval');
        await decide(admin, rejected.id, 'rejection');

        const list = await employee.http.get<Page<TimeOffRequest>>(REQUESTS);
        const cancelStarted = await employee.http.post(`${REQUESTS}/${started.id}/cancel`);
        const cancelRejected = await employee.http.post(`${REQUESTS}/${rejected.id}/cancel`);
        const cancelUpcoming = await employee.http.post<TimeOffRequest>(`${REQUESTS}/${upcoming.id}/cancel`);

        expect(list.body.content.map((request) => [request.id, request.canCancel])).toEqual([
            [rejected.id, false],
            [upcoming.id, true],
            [started.id, false],
        ]);
        expect(cancelStarted.status).toBe(422);
        expect(codeOf(cancelStarted)).toBe('BUSINESS_RULE_VIOLATION');
        expect(cancelRejected.status).toBe(422);
        expect(cancelUpcoming.status).toBe(200);
        expect(cancelUpcoming.body.status).toBe('CANCELED');
    });

    test("nobody cancels someone else's request through the own endpoint", async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const api = await apiAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const owner = await hireEmployee({ api, httpAs }, [adminId]);
        const colleague = await hireEmployee({ api, httpAs }, [adminId]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(owner.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });

        expect((await colleague.http.post(`${REQUESTS}/${request.id}/cancel`)).status).toBe(403);
        expect((await admin.post(`${REQUESTS}/${request.id}/cancel`)).status).toBe(403);
        expect((await (await httpAs(ACCOUNTS.vortexOwner)).post(`${REQUESTS}/${request.id}/cancel`)).status).toBe(403);
        expect((await owner.http.post(`${REQUESTS}/${randomUUID()}/cancel`)).status).toBe(403);
        expect((await owner.http.post(`${REQUESTS}/not-a-uuid/cancel`)).status).toBe(400);
        expect((await colleague.http.get<Page<TimeOffRequest>>(REQUESTS)).body.totalElements).toBe(0);
        expect((await owner.http.get<Page<TimeOffRequest>>(REQUESTS)).body.content[0]?.status).toBe('PENDING');
    });
});
