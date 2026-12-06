import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import {
    codeOf,
    decide,
    fieldsOf,
    hireEmployee,
    type Holiday,
    holidayDates,
    type ManagedTimeOffRequest,
    nextSaturday,
    nextWorkingDay,
    ownBalance,
    requestTimeOff,
    requestTimeOffOk,
    TimeOffType,
    userIdOf,
    workingDaysBetween,
} from '../../support/time-off-helpers.ts';

const HOLIDAYS = '/api/v1/holidays';
const ISO_YEAR_LENGTH = 4;
const THIS_YEAR = Number(todayIso().slice(0, ISO_YEAR_LENGTH));

/** Adds a holiday as the admin (a fresh `Idempotency-Key` each time). */
const addHoliday = async (
    admin: HttpClient,
    holiday: { heldAt: string; name: string; isRecurring: boolean },
): Promise<HttpResult<Holiday>> => admin.post<Holiday>(HOLIDAYS, holiday, { idempotencyKey: true });

/** Adds a holiday and fails the setup unless it is accepted. */
const addHolidayOk = async (
    admin: HttpClient,
    holiday: { heldAt: string; name: string; isRecurring: boolean },
): Promise<Holiday> => {
    const result = await addHoliday(admin, holiday);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

/** Changes a holiday, sending its current version. */
const updateHoliday = async (
    admin: HttpClient,
    holiday: Holiday,
    changes: Partial<Pick<Holiday, 'heldAt' | 'name' | 'isRecurring'>>,
): Promise<HttpResult<Holiday>> =>
    admin.put<Holiday>(`${HOLIDAYS}/${holiday.id}`, {
        heldAt: holiday.heldAt,
        name: holiday.name,
        isRecurring: holiday.isRecurring,
        version: holiday.version,
        ...changes,
    });

/** One year's holidays as the client sees them. */
const yearOf = async (client: HttpClient, year: number): Promise<Holiday[]> => {
    const result = await client.get<{ content: Holiday[] }>(`${HOLIDAYS}?year=${year}`);
    expect(result.status).toBe(200);
    return result.body.content;
};

/** The holiday on a day, if the year has one. */
const holidayOn = async (client: HttpClient, day: string): Promise<Holiday | undefined> =>
    (await yearOf(client, Number(day.slice(0, ISO_YEAR_LENGTH)))).find((holiday) => holiday.heldAt === day);

/** Removes the holidays a test added, so later tests count working days without them. */
const removeHolidays = async (admin: HttpClient, holidays: Holiday[]): Promise<void> => {
    for (const holiday of holidays) {
        expect((await admin.delete(`${HOLIDAYS}/${holiday.id}`)).status).toBe(204);
    }
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Holidays', () => {
    test("everyone reads a year's holidays; recurring ones are already copied to the next year", async ({
        httpAs,
        visitor,
    }) => {
        const employee = await httpAs(ACCOUNTS.osdbEmployee);

        const seeded = await yearOf(employee, 2026);
        const following = await yearOf(employee, 2027);

        expect(seeded.map((holiday) => holiday.heldAt)).toEqual(seeded.map((holiday) => holiday.heldAt).toSorted());
        expect(seeded).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    heldAt: '2026-12-25',
                    name: 'Christmas Day',
                    isRecurring: true,
                    isCarriedOver: true,
                }),
                expect.objectContaining({
                    heldAt: '2026-11-27',
                    name: 'Company Day',
                    isRecurring: false,
                    isCarriedOver: false,
                }),
            ]),
        );
        expect(following).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ heldAt: '2027-12-25', name: 'Christmas Day', isRecurring: true }),
                expect.objectContaining({ heldAt: '2027-01-01', name: 'New Year’s Day', isRecurring: true }),
            ]),
        );
        expect(following.map((holiday) => holiday.heldAt)).not.toContain('2027-11-27');
        for (const query of ['', '?year=abc', '?year=1800', '?year=2026.5']) {
            const result = await employee.get(`${HOLIDAYS}${query}`);
            expect(result.status, query).toBe(400);
            expect(codeOf(result)).toBe('VALIDATION_FAILED');
        }
        expect((await visitor.get(`${HOLIDAYS}?year=2026`)).status).toBe(401);
    });

    test('an admin adds, changes and removes a holiday; a date is taken once', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const year = THIS_YEAR + 2;
        const key = randomUUID();
        const body = { heldAt: `${year}-07-14`, name: 'Founders Day', isRecurring: false };

        const created = await admin.post<Holiday>(HOLIDAYS, body, { idempotencyKey: key });
        const retried = await admin.post<Holiday>(HOLIDAYS, body, { idempotencyKey: key });
        const duplicate = await addHoliday(admin, { ...body, name: 'Another' });
        const withoutKey = await admin.post(HOLIDAYS, { ...body, heldAt: `${year}-07-20` });

        expect(created.status).toBe(200);
        expect(created.body).toMatchObject({ ...body, isCarriedOver: false });
        expect(retried.body.id).toBe(created.body.id);
        expect(duplicate.status).toBe(409);
        expect(codeOf(duplicate)).toBe('CONFLICT');
        expect(fieldsOf(duplicate)).toEqual(['heldAt']);
        expect(withoutKey.status).toBe(400);
        const neighbour = await addHolidayOk(admin, { heldAt: `${year}-07-15`, name: 'Day after', isRecurring: false });

        const onTakenDate = await updateHoliday(admin, created.body, { heldAt: neighbour.heldAt });
        const moved = await updateHoliday(admin, created.body, { heldAt: `${year}-07-16`, name: 'Founders Week' });
        const stale = await updateHoliday(admin, created.body, { name: 'Stale' });
        expect(onTakenDate.status).toBe(409);
        expect(fieldsOf(onTakenDate)).toEqual(['heldAt']);
        expect(moved.status).toBe(200);
        expect(moved.body).toMatchObject({
            id: created.body.id,
            heldAt: `${year}-07-16`,
            name: 'Founders Week',
            version: created.body.version + 1,
        });
        expect(stale.status).toBe(409);
        expect(codeOf(stale)).toBe('CONCURRENT_MODIFICATION');
        expect((await yearOf(admin, year)).map((holiday) => [holiday.heldAt, holiday.name])).toEqual([
            [`${year}-07-15`, 'Day after'],
            [`${year}-07-16`, 'Founders Week'],
        ]);

        expect((await admin.delete(`${HOLIDAYS}/${created.body.id}`)).status).toBe(204);
        expect((await admin.delete(`${HOLIDAYS}/${created.body.id}`)).status).toBe(404);
        expect((await updateHoliday(admin, moved.body, { name: 'Gone' })).status).toBe(404);
        expect((await yearOf(admin, year)).map((holiday) => holiday.id)).toEqual([neighbour.id]);
        await removeHolidays(admin, [neighbour]);
    });

    test('employees, visitors and other companies cannot change holidays', async ({ httpAs, visitor }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const vortexOwner = await httpAs(ACCOUNTS.vortexOwner);
        const year = THIS_YEAR + 2;
        const holiday = await addHolidayOk(owner, { heldAt: `${year}-08-03`, name: 'Summer Day', isRecurring: false });
        const path = `${HOLIDAYS}/${holiday.id}`;
        const change = { heldAt: holiday.heldAt, name: 'Taken over', isRecurring: false, version: holiday.version };

        expect((await addHoliday(employee, { heldAt: `${year}-08-04`, name: 'Mine', isRecurring: false })).status).toBe(
            403,
        );
        expect((await employee.put(path, change)).status).toBe(403);
        expect((await employee.delete(path)).status).toBe(403);
        expect((await visitor.post(HOLIDAYS, change, { idempotencyKey: true })).status).toBe(401);
        expect((await visitor.put(path, change)).status).toBe(401);
        expect((await visitor.delete(path)).status).toBe(401);
        expect((await vortexOwner.put(path, change)).status).toBe(404);
        expect((await vortexOwner.delete(path)).status).toBe(404);
        expect((await owner.put(`${HOLIDAYS}/${randomUUID()}`, change)).status).toBe(404);
        expect((await owner.delete(`${HOLIDAYS}/not-a-uuid`)).status).toBe(400);
        expect((await yearOf(vortexOwner, year)).map((item) => item.heldAt)).not.toContain(holiday.heldAt);
        const vortexHoliday = await addHolidayOk(vortexOwner, {
            heldAt: holiday.heldAt,
            name: 'Vortex Summer Day',
            isRecurring: false,
        });
        expect(await holidayOn(owner, holiday.heldAt)).toMatchObject({ id: holiday.id, name: 'Summer Day' });
        await removeHolidays(vortexOwner, [vortexHoliday]);
        await removeHolidays(owner, [holiday]);
    });

    test('invalid holidays name their field', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const heldAt = `${THIS_YEAR + 2}-09-01`;
        const cases = [
            { body: { heldAt, name: '', isRecurring: false }, field: 'name' },
            { body: { heldAt, name: '   ', isRecurring: false }, field: 'name' },
            { body: { heldAt, name: 'x'.repeat(101), isRecurring: false }, field: 'name' },
            { body: { heldAt: '2026-02-30', name: 'Leap', isRecurring: false }, field: 'heldAt' },
            { body: { heldAt, name: 'Flag' }, field: 'isRecurring' },
            { body: { heldAt, name: 'Flag', isRecurring: 'yes' }, field: 'isRecurring' },
        ];

        for (const { body, field } of cases) {
            const result = await admin.post(HOLIDAYS, body, { idempotencyKey: true });
            expect(result.status, JSON.stringify(body)).toBe(400);
            expect(codeOf(result)).toBe('VALIDATION_FAILED');
            expect(fieldsOf(result)).toEqual([field]);
        }
        const longest = await addHolidayOk(admin, { heldAt, name: 'x'.repeat(100), isRecurring: false });
        const withoutVersion = await admin.put(`${HOLIDAYS}/${longest.id}`, { heldAt, name: 'No version' });
        expect(withoutVersion.status).toBe(400);
        expect(fieldsOf(withoutVersion)).toEqual(expect.arrayContaining(['isRecurring', 'version']));
        await removeHolidays(admin, [longest]);
    });
});

test.describe('Holidays and working days', () => {
    test('adding, moving and removing a holiday keeps the days of held requests in step', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const api = await apiAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const asker = await hireEmployee({ api, httpAs }, [adminId]);
        const approver = await hireEmployee({ api, httpAs }, [adminId]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, 60));
        const startsAt = nextWorkingDay(addDays(today, 14), holidays);
        const endsAt = addDays(startsAt, 8);
        const inside = nextWorkingDay(startsAt, holidays);
        const saturday = nextSaturday(startsAt);
        const outside = nextWorkingDay(endsAt, holidays);
        const fullDays = workingDaysBetween(startsAt, endsAt, holidays);
        const period = { startsAt, endsAt };
        const rejected = await requestTimeOffOk(asker.http, { type: TimeOffType.VACATION, ...period });
        await decide(admin, rejected.id, 'rejection');
        const pending = await requestTimeOffOk(asker.http, { type: TimeOffType.DAY_OFF, ...period });
        const approved = await requestTimeOffOk(approver.http, { type: TimeOffType.DAY_OFF, ...period });
        await decide(admin, approved.id, 'approval');
        const daysOf = async (): Promise<number[]> => {
            const requests = [pending, approved, rejected].map(
                async (request) =>
                    (await admin.get<ManagedTimeOffRequest>(`/api/v1/time-off-requests/${request.id}`)).body.days,
            );
            return Promise.all(requests);
        };
        expect(inside < endsAt && saturday < endsAt).toBe(true);
        expect(await daysOf()).toEqual([fullDays, fullDays, fullDays]);

        const holiday = await addHolidayOk(admin, { heldAt: inside, name: 'Surprise Day', isRecurring: false });
        expect(await daysOf()).toEqual([fullDays - 1, fullDays - 1, fullDays]);
        expect(await ownBalance(asker.http, TimeOffType.DAY_OFF)).toMatchObject({ pending: fullDays - 1 });

        const weekendHoliday = await addHolidayOk(admin, { heldAt: saturday, name: 'Weekend Day', isRecurring: false });
        expect(await daysOf()).toEqual([fullDays - 1, fullDays - 1, fullDays]);

        const movedOut = await updateHoliday(admin, holiday, { heldAt: outside });
        expect(movedOut.status).toBe(200);
        expect(await daysOf()).toEqual([fullDays, fullDays, fullDays]);

        const renamed = await updateHoliday(admin, movedOut.body, { name: 'Renamed Day' });
        expect(await daysOf()).toEqual([fullDays, fullDays, fullDays]);

        const movedIn = await updateHoliday(admin, renamed.body, { heldAt: inside });
        expect(movedIn.status).toBe(200);
        expect(await daysOf()).toEqual([fullDays - 1, fullDays - 1, fullDays]);

        await removeHolidays(admin, [movedIn.body, weekendHoliday]);
        expect(await daysOf()).toEqual([fullDays, fullDays, fullDays]);
    });

    test('a new request does not count a holiday, and one made only of holidays is refused', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const today = todayIso();
        const holidays = await holidayDates(admin, today, addDays(today, 60));
        const day = nextWorkingDay(addDays(today, 7), holidays);
        const following = nextWorkingDay(day, holidays);
        const holiday = await addHolidayOk(admin, { heldAt: day, name: 'Bridge Day', isRecurring: false });

        const onlyHoliday = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: day,
        });
        const around = await requestTimeOff(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: following,
        });

        expect(onlyHoliday.status).toBe(422);
        expect(fieldsOf(onlyHoliday)).toEqual(['endsAt']);
        expect(around.status).toBe(200);
        expect(around.body.days).toBe(1);
        await removeHolidays(admin, [holiday]);
        expect((await admin.get<ManagedTimeOffRequest>(`/api/v1/time-off-requests/${around.body.id}`)).body.days).toBe(
            2,
        );
    });

    test('a recurring holiday is copied to the next year once, never over a taken date', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const nextYear = THIS_YEAR + 1;

        const recurring = await addHolidayOk(admin, {
            heldAt: `${THIS_YEAR}-08-10`,
            name: 'Harvest Day',
            isRecurring: true,
        });
        const single = await addHolidayOk(admin, { heldAt: `${THIS_YEAR}-08-11`, name: 'Once', isRecurring: false });
        const future = await addHolidayOk(admin, { heldAt: `${nextYear}-08-12`, name: 'Later', isRecurring: true });
        const taken = await addHolidayOk(admin, { heldAt: `${nextYear}-08-13`, name: 'Taken', isRecurring: false });
        const blocked = await addHolidayOk(admin, { heldAt: `${THIS_YEAR}-08-13`, name: 'Blocked', isRecurring: true });

        expect(recurring.isCarriedOver).toBe(true);
        expect(blocked.isCarriedOver).toBe(true);
        expect(future.isCarriedOver).toBe(false);
        const copy = await holidayOn(admin, `${nextYear}-08-10`);
        expect(copy).toMatchObject({ name: 'Harvest Day', isRecurring: true, isCarriedOver: false });
        expect(await holidayOn(admin, `${nextYear}-08-11`)).toBeUndefined();
        expect(await holidayOn(admin, `${nextYear}-08-13`)).toMatchObject({ id: taken.id, name: 'Taken' });
        expect(await holidayOn(admin, `${nextYear + 1}-08-12`)).toBeUndefined();

        await removeHolidays(admin, copy ? [copy] : []);
        await updateHoliday(admin, recurring, { name: 'Harvest Festival' });
        expect(await holidayOn(admin, `${nextYear}-08-10`)).toBeUndefined();

        const madeRecurring = await updateHoliday(admin, single, { isRecurring: true });
        expect(madeRecurring.body).toMatchObject({ isRecurring: true, isCarriedOver: true });
        const secondCopy = await holidayOn(admin, `${nextYear}-08-11`);
        expect(secondCopy).toMatchObject({ name: 'Once', isRecurring: true });

        await removeHolidays(admin, [
            recurring,
            madeRecurring.body,
            future,
            taken,
            blocked,
            ...(secondCopy ? [secondCopy] : []),
        ]);
    });
});
