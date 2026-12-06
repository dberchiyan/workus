import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { HttpClient } from '../../support/http.ts';
import {
    addReview,
    createApprovedCompany,
    type ErrorBody,
    expectedMean,
    type FreshCompany,
    grantPlan,
    type Hired,
    hireEmployee,
    mondayFrom,
    userIdOf,
    workingDays,
} from '../../support/review-helpers.ts';

const DOMAIN = 'northwind.test';
const MONTHS = 12;

interface Group {
    id: string;
    name: string;
}

interface Movement {
    employeeId: string;
    firstName: string;
    movedAt: string;
}

interface TenureFigure extends Group {
    averageMonths: number;
    employees: number;
}

interface Money {
    amount: string;
    currency: string;
}

interface Insights {
    headcount: {
        groups: Group[];
        months: { month: number; counts: number[] | null }[];
        current: number;
        previous: number;
    };
    tenure: {
        averageMonths: number | null;
        previousAverageMonths: number | null;
        groups: (TenureFigure & { items: TenureFigure[] })[];
    };
    turnover: {
        months: { month: number; hired: Movement[]; left: Movement[] }[];
        hiredTotal: number;
        leftTotal: number;
        rate: number | null;
        previousRate: number | null;
    };
    absence: {
        top: { person: { employeeId: string }; days: number; byType: Record<string, number> }[];
        averageDays: number | null;
        previousAverageDays: number | null;
    };
    salary: {
        average: Money | null;
        previousAverage: Money | null;
        groups: (Group & { average: Money; employees: number })[];
    };
}

interface Position {
    id: string;
    title: string;
    category: Group;
}

interface Arranged {
    company: FreshCompany;
    year: number;
    first: Position;
    second: Position;
    ada: Hired;
    ben: Hired;
    cleo: Hired;
    adaDays: number;
}

const THIS_YEAR = new Date().getUTCFullYear();
const YEAR = THIS_YEAR - 1;
const BEFORE = YEAR - 1;

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;

/** Whole months from `start` to `end`, as the product counts tenure. */
const wholeMonths = (start: string, end: string): number => {
    const [startYear = 0, startMonth = 0, startDay = 0] = start.split('-').map(Number);
    const [endYear = 0, endMonth = 0, endDay = 0] = end.split('-').map(Number);
    const months = (endYear - startYear) * MONTHS + endMonth - startMonth;
    return Math.max(0, endDay < startDay ? months - 1 : months);
};

const insightsOf = async (client: HttpClient, params: string): Promise<{ status: number; body: Insights }> =>
    client.get<Insights>(`/api/v1/insights?${params}`);

/** Signs the employee in with the one-time password and asks for time off; returns the request id. */
const askTimeOff = async (
    employee: HttpClient,
    type: 'VACATION' | 'SICK_DAY' | 'DAY_OFF',
    startsAt: string,
    endsAt: string,
): Promise<string> => {
    const result = await employee.post<{ id: string }>(
        '/api/v1/time-off/requests',
        { type, startsAt, endsAt },
        { idempotencyKey: true },
    );
    if (result.status !== 200) {
        throw new Error(`time off answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body.id;
};

const decide = async (owner: HttpClient, requestId: string, decision: 'approval' | 'rejection'): Promise<void> => {
    const result = await owner.post(`/api/v1/time-off-requests/${requestId}/${decision}`, {});
    if (result.status !== 200) {
        throw new Error(`${decision} answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
};

/** Two positions in different departments of the company. */
const twoDepartments = async (owner: HttpClient): Promise<[Position, Position]> => {
    const { body } = await owner.get<{ content: Position[] }>('/api/v1/positions');
    const [first] = body.content;
    const second = body.content.find((position) => position.category.id !== first?.category.id);
    if (!first || !second) {
        throw new Error('The new company has fewer than two departments');
    }
    return [first, second];
};

/**
 * A company whose last full year is known exactly: Ada worked all of it (from the year before), Ben joined in March
 * and got a raise in September, Cleo joined in February and left in August. Approved, rejected and pending time off
 * show what absence counts; one approved request crosses into this year to show it is clipped.
 */
const arrangeCompany = async (
    request: Parameters<typeof createApprovedCompany>[0],
    signIn: (account: { email: string; password: string }) => Promise<HttpClient>,
): Promise<Arranged> => {
    const company = await createApprovedCompany(request, signIn, ACCOUNTS.platformAdmin);
    grantPlan(company.organisationId, 'BUSINESS');
    const { owner, ownerUserId } = company;
    const [first, second] = await twoDepartments(owner);
    const responsibleUserIds = [ownerUserId];
    const ada = await hireEmployee(owner, DOMAIN, {
        firstName: 'Ada',
        startsAt: `${BEFORE}-06-15`,
        startingSalary: '3000',
        positionId: first.id,
        responsibleUserIds,
    });
    const ben = await hireEmployee(owner, DOMAIN, {
        firstName: 'Ben',
        startsAt: `${YEAR}-03-10`,
        startingSalary: '5000.25',
        positionId: second.id,
        responsibleUserIds,
    });
    const cleo = await hireEmployee(owner, DOMAIN, {
        firstName: 'Cleo',
        startsAt: `${YEAR}-02-01`,
        startingSalary: '4000',
        positionId: first.id,
        responsibleUserIds,
    });
    await addReview(owner, ben.id, {
        status: 'COMPLETED',
        salary: '5500.25',
        reviewedAt: `${YEAR}-09-01`,
        responsibleUserIds,
    });

    const asAda = await signIn({ email: ada.email, password: ada.temporaryPassword });
    const asBen = await signIn({ email: ben.email, password: ben.temporaryPassword });
    const asCleo = await signIn({ email: cleo.email, password: cleo.temporaryPassword });
    const april = mondayFrom(`${YEAR}-04-01`);
    const may = mondayFrom(`${YEAR}-05-01`);
    const june = mondayFrom(`${YEAR}-06-01`);
    const approved = [
        await askTimeOff(asAda, 'DAY_OFF', april, addDays(april, 4)),
        await askTimeOff(asAda, 'DAY_OFF', `${YEAR}-12-29`, `${THIS_YEAR}-01-02`),
        await askTimeOff(asBen, 'SICK_DAY', may, addDays(may, 1)),
        await askTimeOff(asBen, 'VACATION', june, addDays(june, 2)),
        await askTimeOff(asCleo, 'VACATION', addDays(april, 7), addDays(april, 7)),
    ];
    for (const requestId of approved) {
        await decide(owner, requestId, 'approval');
    }
    await decide(owner, await askTimeOff(asCleo, 'VACATION', may, may), 'rejection');
    await askTimeOff(asCleo, 'DAY_OFF', june, june);

    const { body: profile } = await owner.get<{ version: number }>(`/api/v1/employees/${cleo.id}`);
    const terminated = await owner.put(`/api/v1/employees/${cleo.id}/termination`, {
        terminatedAt: `${YEAR}-08-20`,
        reason: 'RESIGNATION',
        version: profile.version,
    });
    if (terminated.status !== 204) {
        throw new Error(`termination answered ${terminated.status}`);
    }
    const adaDays = 5 + workingDays(`${YEAR}-12-29`, `${YEAR}-12-31`);
    return { company, year: YEAR, first, second, ada, ben, cleo, adaDays };
};

test.describe('Insights API', () => {
    const clients: HttpClient[] = [];
    let arranged: Arranged;

    test.beforeAll(async ({ playwright }) => {
        resetRateLimits();
        const signIn = async (account: { email: string; password: string }): Promise<HttpClient> => {
            const client = await HttpClient.signedIn(playwright.request, account);
            clients.push(client);
            return client;
        };
        arranged = await arrangeCompany(playwright.request, signIn);
    });

    test.afterAll(async () => {
        await Promise.all(clients.map(async (client) => client.dispose()));
    });

    test('headcount is counted at each month end, by department', async () => {
        const { company, first, second } = arranged;

        const { status, body } = await insightsOf(company.owner, `year=${YEAR}`);

        expect(status).toBe(200);
        expect(body.headcount.groups).toHaveLength(2);
        expect(body.headcount.groups).toEqual(expect.arrayContaining([first.category, second.category]));
        const column = (group: Group): (number | undefined)[] => {
            const index = body.headcount.groups.findIndex((candidate) => candidate.id === group.id);
            return body.headcount.months.map((month) => month.counts?.[index]);
        };
        expect(body.headcount.months.map((month) => month.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(column(first.category)).toEqual([1, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1]);
        expect(column(second.category)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
        expect(body.headcount.current).toBe(2);
        expect(body.headcount.previous).toBe(1);
    });

    test('tenure averages whole months of the people employed at the end of the year', async () => {
        const { company, first, second } = arranged;
        const yearEnd = `${YEAR}-12-31`;
        const adaMonths = wholeMonths(`${BEFORE}-06-15`, yearEnd);
        const benMonths = wholeMonths(`${YEAR}-03-10`, yearEnd);

        const { body } = await insightsOf(company.owner, `year=${YEAR}`);

        expect([adaMonths, benMonths]).toEqual([18, 9]);
        expect(body.tenure.averageMonths).toBe(Math.round((adaMonths + benMonths) / 2));
        expect(body.tenure.previousAverageMonths).toBe(wholeMonths(`${BEFORE}-06-15`, `${BEFORE}-12-31`));
        const byId = new Map(body.tenure.groups.map((group) => [group.id, group]));
        expect(byId.get(first.category.id)).toEqual({
            ...first.category,
            averageMonths: adaMonths,
            employees: 1,
            items: [{ id: first.id, name: first.title, averageMonths: adaMonths, employees: 1 }],
        });
        expect(byId.get(second.category.id)).toEqual({
            ...second.category,
            averageMonths: benMonths,
            employees: 1,
            items: [{ id: second.id, name: second.title, averageMonths: benMonths, employees: 1 }],
        });
    });

    test('turnover lists starts and leaves by month and rates leavers against the average headcount', async () => {
        const { company, ben, cleo } = arranged;
        const monthEndCounts = [1, 2, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2];
        const averageHeadcount = monthEndCounts.reduce((sum, count) => sum + count, 0) / MONTHS;

        const { body } = await insightsOf(company.owner, `year=${YEAR}`);

        const moves = body.turnover.months.map((month) => ({
            month: month.month,
            hired: month.hired.map((person) => [person.employeeId, person.movedAt]),
            left: month.left.map((person) => [person.employeeId, person.movedAt]),
        }));
        expect(moves.filter((month) => month.hired.length > 0 || month.left.length > 0)).toEqual([
            { month: 2, hired: [[cleo.id, `${YEAR}-02-01`]], left: [] },
            { month: 3, hired: [[ben.id, `${YEAR}-03-10`]], left: [] },
            { month: 8, hired: [], left: [[cleo.id, `${YEAR}-08-20`]] },
        ]);
        expect(body.turnover.hiredTotal).toBe(2);
        expect(body.turnover.leftTotal).toBe(1);
        expect(body.turnover.rate).toBe(oneDecimal((1 / averageHeadcount) * 100));
        expect(body.turnover.rate).toBe(42.9);
        expect(body.turnover.previousRate).toBe(0);
    });

    test('absence counts approved working days inside the year only', async () => {
        const { company, ada, ben, cleo, adaDays } = arranged;

        const { body } = await insightsOf(company.owner, `year=${YEAR}`);

        expect(body.absence.top).toEqual([
            {
                person: expect.objectContaining({ employeeId: ada.id, firstName: 'Ada' }),
                days: adaDays,
                byType: { VACATION: 0, SICK_DAY: 0, DAY_OFF: adaDays },
            },
            {
                person: expect.objectContaining({ employeeId: ben.id, firstName: 'Ben' }),
                days: 5,
                byType: { VACATION: 3, SICK_DAY: 2, DAY_OFF: 0 },
            },
            {
                person: expect.objectContaining({ employeeId: cleo.id, firstName: 'Cleo' }),
                days: 1,
                byType: { VACATION: 1, SICK_DAY: 0, DAY_OFF: 0 },
            },
        ]);
        expect(body.absence.averageDays).toBe(oneDecimal((adaDays + 5 + 1) / 2));
        expect(body.absence.previousAverageDays).toBe(0);
    });

    test('average salary is the mean of the latest completed salaries, to the cent, rounded half up', async () => {
        const { company, first, second } = arranged;

        const { body } = await insightsOf(company.owner, `year=${YEAR}`);

        expect(expectedMean(['3000', '5500.25'])).toBe('4250.1300');
        expect(body.salary).toEqual({
            average: { amount: '4250.1300', currency: 'USD' },
            previousAverage: { amount: '3000.0000', currency: 'USD' },
            groups: [
                { ...second.category, average: { amount: '5500.2500', currency: 'USD' }, employees: 1 },
                { ...first.category, average: { amount: '3000.0000', currency: 'USD' }, employees: 1 },
            ],
        });
    });

    test('one department narrows every figure to its people, grouped by position', async () => {
        const { company, first, ada, cleo, adaDays } = arranged;

        const { body } = await insightsOf(company.owner, `year=${YEAR}&categoryId=${first.category.id}`);

        expect(body.headcount.groups).toEqual([{ id: first.id, name: first.title }]);
        expect(body.headcount.months.map((month) => month.counts)).toEqual([
            [1],
            [2],
            [2],
            [2],
            [2],
            [2],
            [2],
            [1],
            [1],
            [1],
            [1],
            [1],
        ]);
        expect(body.headcount.current).toBe(1);
        expect(body.tenure.averageMonths).toBe(18);
        expect(body.turnover.hiredTotal).toBe(1);
        expect(body.turnover.leftTotal).toBe(1);
        expect(body.turnover.rate).toBe(oneDecimal((1 / (18 / MONTHS)) * 100));
        expect(body.absence.top.map((leader) => leader.person.employeeId)).toEqual([ada.id, cleo.id]);
        expect(body.absence.averageDays).toBe(adaDays + 1);
        expect(body.salary.average).toEqual({ amount: '3000.0000', currency: 'USD' });
        expect(body.salary.groups).toEqual([
            { id: first.id, name: first.title, average: { amount: '3000.0000', currency: 'USD' }, employees: 1 },
        ]);
    });

    test('this year compares with the last one and leaves months to come empty', async () => {
        const { company } = arranged;
        const thisMonth = new Date().getUTCMonth() + 1;

        const { body } = await insightsOf(company.owner, `year=${THIS_YEAR}`);

        expect(body.headcount.current).toBe(2);
        expect(body.headcount.previous).toBe(2);
        expect(body.tenure.previousAverageMonths).toBe(14);
        expect(body.turnover.previousRate).toBe(42.9);
        expect(body.salary.average).toEqual({ amount: '4250.1300', currency: 'USD' });
        expect(body.salary.previousAverage).toEqual({ amount: '4250.1300', currency: 'USD' });
        expect(body.absence.previousAverageDays).toBe(oneDecimal((arranged.adaDays + 6) / 2));
        expect(body.headcount.months.filter((month) => month.month > thisMonth).every((month) => !month.counts)).toBe(
            true,
        );
        expect(body.headcount.months.filter((month) => month.month <= thisMonth).every((month) => month.counts)).toBe(
            true,
        );
    });

    test('another company’s department filters to nobody', async ({ httpAs }) => {
        const osdb = await httpAs(ACCOUNTS.osdbAdmin);
        const { body: positions } = await osdb.get<{ content: Position[] }>('/api/v1/positions');
        const foreign = positions.content[0]?.category.id ?? '';

        const { status, body } = await insightsOf(arranged.company.owner, `year=${YEAR}&categoryId=${foreign}`);

        expect(status).toBe(200);
        expect(body.headcount).toMatchObject({ groups: [], current: 0, previous: 0 });
        expect(body.tenure).toEqual({ averageMonths: null, previousAverageMonths: null, groups: [] });
        expect(body.turnover).toMatchObject({ hiredTotal: 0, leftTotal: 0, rate: null, previousRate: null });
        expect(body.absence).toEqual({ top: [], averageDays: null, previousAverageDays: null });
        expect(body.salary).toEqual({ average: null, previousAverage: null, groups: [] });
    });

    test('the year and the department are validated', async () => {
        const queries = [
            '',
            'year=1999',
            `year=${THIS_YEAR + 1}`,
            'year=abc',
            `year=${YEAR}.5`,
            `year=${YEAR}&categoryId=finance`,
        ];

        for (const params of queries) {
            const result = await arranged.company.owner.get<ErrorBody>(`/api/v1/insights?${params}`);
            expect(result.status, params).toBe(400);
            expect(result.body.error, params).toBe('VALIDATION_FAILED');
        }
    });

    test('only admins read insights: employee 403, visitor 401', async ({ httpAs, visitor }) => {
        const employee = await httpAs({ email: arranged.ada.email, password: arranged.ada.temporaryPassword });

        const refused = await employee.get<ErrorBody>(`/api/v1/insights?year=${YEAR}`);
        const anonymous = await visitor.get<ErrorBody>(`/api/v1/insights?year=${YEAR}`);

        expect(refused.status).toBe(403);
        expect(refused.body.error).toBe('FORBIDDEN');
        expect(anonymous.status).toBe(401);
        expect(anonymous.body.error).toBe('UNAUTHORIZED');
    });
});

test.describe('Insights plan gate', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('insights need the Business plan; reviews open from Team', async ({ playwright, httpAs }) => {
        const company = await createApprovedCompany(playwright.request, httpAs, ACCOUNTS.platformAdmin);
        const hired = await hireEmployee(company.owner, DOMAIN);
        const reviews = `/api/v1/employees/${hired.id}/reviews`;
        const insights = `/api/v1/insights?year=${THIS_YEAR}`;
        const gate = async (path: string): Promise<[number, string]> => {
            const result = await company.owner.get<ErrorBody>(path);
            return [result.status, result.body.error];
        };

        expect(await gate(insights)).toEqual([403, 'PLAN_UPGRADE_REQUIRED']);
        expect(await gate(reviews)).toEqual([403, 'PLAN_UPGRADE_REQUIRED']);

        grantPlan(company.organisationId, 'TEAM');
        expect(await gate(insights)).toEqual([403, 'PLAN_UPGRADE_REQUIRED']);
        expect((await company.owner.get(reviews)).status).toBe(200);
        await addReview(company.owner, hired.id, { responsibleUserIds: [await userIdOf(company.owner)] });

        grantPlan(company.organisationId, 'BUSINESS');
        expect((await company.owner.get(insights)).status).toBe(200);
    });
});
