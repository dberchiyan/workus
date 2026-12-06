import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, isoDay, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';
import {
    codeOf,
    decide,
    hireEmployee,
    type Holiday,
    holidayDates,
    nextWorkingDay,
    requestTimeOffOk,
    TimeOffType,
    userIdOf,
} from '../../support/time-off-helpers.ts';

const CALENDAR = '/api/v1/time-off/calendar';
const ISO_MONTH_LENGTH = 7;
const ISO_YEAR_LENGTH = 4;

interface CalendarRequest {
    id: string;
    type: string;
    status: string;
    startsAt: string;
    endsAt: string;
    days: number;
}

interface CalendarRow {
    employee: { id: string; userId: string; lastName: string; startsAt: string; terminatedAt: string | null };
    requests: CalendarRequest[];
}

interface Calendar {
    content: CalendarRow[];
    totalElements: number;
    from: string;
    to: string;
    holidays: { heldAt: string; name: string }[];
}

/** The first day of the month `months` after the one holding `day`. */
const firstOfMonth = (day: string, months: number): string => {
    const date = new Date(`${day}T00:00:00Z`);
    return isoDay(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)));
};

const monthOf = (day: string): string => day.slice(0, ISO_MONTH_LENGTH);

/** The calendar of one month for a search, failing the test on anything but 200. */
const calendarOf = async (client: HttpClient, month: string, query: string): Promise<Calendar> => {
    const result = await client.get<Calendar>(`${CALENDAR}?month=${month}&${query}`);
    expect(result.status, query).toBe(200);
    return result.body;
};

/** The last word of a generated last name — unique per run, so a search finds only this test's people. */
const searchTokenOf = (lastName: string): string => lastName.split(' ').at(-1) ?? lastName;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Time-off calendar', () => {
    test("every signed-in user sees a month's approved and pending requests and its holidays", async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const colleague = await httpAs(ACCOUNTS.osdbEmployee);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const monthStart = firstOfMonth(todayIso(), 1);
        const monthEnd = addDays(firstOfMonth(todayIso(), 2), -1);
        const holidays = await holidayDates(admin, monthStart, monthEnd);
        const approvedDay = nextWorkingDay(addDays(monthStart, -1), holidays);
        const pendingDay = nextWorkingDay(approvedDay, holidays);
        const rejectedDay = nextWorkingDay(pendingDay, holidays);
        const canceledDay = nextWorkingDay(rejectedDay, holidays);
        const ask = async (type: TimeOffType, day: string): Promise<CalendarRequest> => {
            const { id, startsAt, endsAt, days, status } = await requestTimeOffOk(employee.http, {
                type,
                startsAt: day,
                endsAt: day,
            });
            return { id, type, status, startsAt, endsAt, days };
        };
        const approved = await ask(TimeOffType.VACATION, approvedDay);
        const pending = await ask(TimeOffType.SICK_DAY, pendingDay);
        const rejected = await ask(TimeOffType.DAY_OFF, rejectedDay);
        const canceled = await ask(TimeOffType.DAY_OFF, canceledDay);
        await decide(admin, approved.id, 'approval');
        await decide(admin, rejected.id, 'rejection');
        await decide(admin, canceled.id, 'cancellation');
        const yearHolidays = await colleague.get<{ content: Holiday[] }>(
            `/api/v1/holidays?year=${monthStart.slice(0, ISO_YEAR_LENGTH)}`,
        );
        const search = `search=${searchTokenOf(employee.lastName)}`;

        const calendar = await calendarOf(colleague, monthOf(monthStart), search);

        expect(calendar).toMatchObject({ from: monthStart, to: monthEnd, totalElements: 1 });
        expect(calendar.holidays).toEqual(
            yearHolidays.body.content
                .filter((holiday) => monthOf(holiday.heldAt) === monthOf(monthStart))
                .map(({ heldAt, name }) => ({ heldAt, name })),
        );
        expect(calendar.content[0]?.employee).toMatchObject({
            id: employee.employeeId,
            userId: employee.userId,
            startsAt: todayIso(),
            terminatedAt: null,
        });
        expect(
            calendar.content[0]?.requests.toSorted((left, right) => left.startsAt.localeCompare(right.startsAt)),
        ).toEqual([{ ...approved, status: 'APPROVED' }, pending]);
        const sickOnly = await calendarOf(admin, monthOf(monthStart), `${search}&types=SICK_DAY`);
        expect(sickOnly.content[0]?.requests.map((request) => request.id)).toEqual([pending.id]);
        const vacationAndDaysOff = await calendarOf(admin, monthOf(monthStart), `${search}&types=VACATION,DAY_OFF`);
        expect(vacationAndDaysOff.content[0]?.requests.map((request) => request.id)).toEqual([approved.id]);
    });

    test('a request across the month end shows in both months; a month before the start shows nobody', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const nextMonthStart = firstOfMonth(todayIso(), 2);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: addDays(nextMonthStart, -3),
            endsAt: addDays(nextMonthStart, 3),
        });
        const search = `search=${searchTokenOf(employee.lastName)}`;

        const before = await calendarOf(admin, monthOf(addDays(nextMonthStart, -1)), search);
        const after = await calendarOf(admin, monthOf(nextMonthStart), search);
        const current = await calendarOf(admin, monthOf(todayIso()), search);
        const previous = await calendarOf(admin, monthOf(firstOfMonth(todayIso(), -1)), search);

        expect(before.content[0]?.requests.map((item) => [item.id, item.startsAt, item.days])).toEqual([
            [request.id, request.startsAt, request.days],
        ]);
        expect(after.content[0]?.requests.map((item) => [item.id, item.endsAt])).toEqual([
            [request.id, request.endsAt],
        ]);
        expect(current.totalElements).toBe(1);
        expect(current.content[0]?.requests).toEqual([]);
        expect(previous).toMatchObject({ totalElements: 0, content: [] });
    });

    test('people page by name and the search stays inside the company', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const api = await apiAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const first = newPerson('osdb.io');
        const secondBase = newPerson('osdb.io');
        const second = {
            ...secondBase,
            lastName: `${first.lastName}x`,
            fullName: `${secondBase.firstName} ${first.lastName}x`,
        };
        const firstHired = await hireEmployee({ api, httpAs }, [adminId], first);
        const secondHired = await hireEmployee({ api, httpAs }, [adminId], second);
        const month = monthOf(todayIso());
        const search = `search=${searchTokenOf(first.lastName)}`;
        const idsOf = async (query: string): Promise<string[]> =>
            (await calendarOf(admin, month, `${search}&${query}`)).content.map((row) => row.employee.id);

        expect(await idsOf('size=1&page=0')).toEqual([firstHired.employeeId]);
        expect(await idsOf('size=1&page=1')).toEqual([secondHired.employeeId]);
        expect(await idsOf('sort=name,desc')).toEqual([secondHired.employeeId, firstHired.employeeId]);
        expect((await calendarOf(admin, month, `${search}&size=1`)).totalElements).toBe(2);
        expect(
            (await calendarOf(admin, month, `search=${second.lastName.split(' ').at(-1) ?? ''}`)).totalElements,
        ).toBe(1);
        expect((await calendarOf(await httpAs(ACCOUNTS.vortexOwner), month, search)).totalElements).toBe(0);
        expect((await admin.get(`${CALENDAR}?month=${month}&sort=startsAt,asc`)).status).toBe(400);
    });

    test('a bad month or type is refused and a visitor is not let in', async ({ httpAs, visitor }) => {
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const month = monthOf(todayIso());

        for (const query of ['', 'month=2026-13', 'month=2026-1', 'month=december', `month=${month}&types=REMOTE`]) {
            const result = await employee.get(`${CALENDAR}?${query}`);
            expect(result.status, query).toBe(400);
            expect(codeOf(result)).toBe('VALIDATION_FAILED');
        }
        expect((await visitor.get(`${CALENDAR}?month=${month}`)).status).toBe(401);
    });
});
