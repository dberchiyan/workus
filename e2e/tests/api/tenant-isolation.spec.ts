import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { HttpClient } from '../../support/http.ts';
import {
    ACCESS,
    ADMIN_ACCESS,
    callRoute,
    EXTRA_ACCOUNTS,
    fillPath,
    hasPathId,
    outcome,
    OWNERSHIP_ACCESS,
    type PathIds,
    readCompanyIds,
    type Route,
    routeName,
    routesWith,
    snapshotCompany,
    TENANT_ACCESS,
    unknownIds,
} from '../../support/policy-helpers.ts';

const TODAY = todayIso();
const MONTH = TODAY.slice(0, 7);
const MONTH_START = `${MONTH}-01`;
const MONTH_END = addDays(`${addDays(MONTH_START, 31).slice(0, 7)}-01`, -1);

interface Company {
    owner: HttpClient;
    admin: HttpClient;
    ids: PathIds;
    domain: string;
}

interface Person {
    id: string;
    userId: string;
}

/** The status every tenant route with an id must give a caller from another company — the same as an unknown id. */
const expectedStatus = (route: Route): number => (OWNERSHIP_ACCESS.includes(route.access) ? 403 : 404);

/**
 * Calls each route as the attacker's owner on the victim's ids and on unknown ids; lists each route whose foreign-id
 * answer differs from the expected status or from the unknown-id answer.
 */
const answersUnlikeUnknown = async (attacker: Company, victim: Company, routes: Route[]): Promise<string[]> => {
    const answers: string[] = [];
    for (const route of routes) {
        const foreign = outcome(await callRoute(attacker.owner, route, fillPath(route, victim.ids)));
        const unknown = outcome(await callRoute(attacker.owner, route, fillPath(route, unknownIds())));
        if (foreign.status !== expectedStatus(route) || JSON.stringify(foreign) !== JSON.stringify(unknown)) {
            answers.push(`${routeName(route)} → ${JSON.stringify(foreign)}, unknown → ${JSON.stringify(unknown)}`);
        }
    }
    return answers;
};

/** Every list a company's owner, admin and employees read, with its query, for the leak check. */
const listPaths = (ids: PathIds): string[] => [
    '/api/v1/employees?size=100',
    '/api/v1/employees?status=TERMINATED&size=100',
    '/api/v1/employees/summary',
    `/api/v1/employees/${ids.employeeId}`,
    `/api/v1/employees/${ids.employeeId}/activity?size=100`,
    `/api/v1/employees/${ids.employeeId}/security-log?size=100`,
    `/api/v1/employees/${ids.employeeId}/time-off/balances`,
    '/api/v1/time-off-requests?state=PENDING&size=100',
    '/api/v1/time-off-requests?state=CLOSED&size=100',
    `/api/v1/time-off/calendar?month=${MONTH}&size=100`,
    `/api/v1/holidays?year=${TODAY.slice(0, 4)}`,
    '/api/v1/structure',
    `/api/v1/structure/positions/${ids.positionId}/employees?size=100`,
    '/api/v1/positions',
    '/api/v1/position-categories',
    '/api/v1/responsible-candidates',
    '/api/v1/organisation',
    '/api/v1/organisation/administrators?size=100',
    '/api/v1/dashboard/admin',
    `/api/v1/dashboard/admin/requests?from=${TODAY}T00:00:00.000Z&to=${addDays(TODAY, 1)}T00:00:00.000Z&size=100`,
    `/api/v1/dashboard/admin/reviews?from=${MONTH_START}&to=${MONTH_END}&size=100`,
    `/api/v1/dashboard/admin/birthdays?from=${MONTH_START}&to=${MONTH_END}&size=100`,
    '/api/v1/notifications?size=100',
    '/api/v1/auth/security-log?size=100',
    '/api/v1/tasks',
    '/api/v1/tasks/assigned',
    `/api/v1/tasks/${ids.taskId}`,
    `/api/v1/employees/${ids.employeeId}/tasks?size=100`,
    '/api/v1/task-assignee-candidates',
];

/**
 * The other company's ids that must never show up: its people, users, requests, comments, holidays, structure, tasks
 * and task comments.
 */
const fingerprint = async (company: Company): Promise<string[]> => {
    const [active, terminated, pending, closed, board] = await Promise.all([
        company.owner.get<{ content: Person[] }>('/api/v1/employees?size=100'),
        company.owner.get<{ content: Person[] }>('/api/v1/employees?status=TERMINATED&size=100'),
        company.owner.get<{ content: { id: string }[] }>('/api/v1/time-off-requests?state=PENDING&size=100'),
        company.owner.get<{ content: { id: string }[] }>('/api/v1/time-off-requests?state=CLOSED&size=100'),
        company.owner.get<{ columns: { tasks: { id: string }[] }[] }>('/api/v1/tasks'),
    ]);
    const people = [...active.body.content, ...terminated.body.content].flatMap((person) => [person.id, person.userId]);
    const requests = [...pending.body.content, ...closed.body.content].map((request) => request.id);
    const tasks = board.body.columns.flatMap((column) => column.tasks.map((task) => task.id));
    const { ids } = company;
    return [
        ...people,
        ...requests,
        ...tasks,
        ids.commentId,
        ids.taskCommentId,
        ids.holidayId,
        ids.departmentId,
        ids.positionId,
        ids.userId,
    ];
};

test.describe('Tenant isolation', () => {
    let osdb: Company;
    let vortex: Company;
    let employee: HttpClient;

    test.beforeAll(async ({ playwright }) => {
        resetRateLimits();
        const { request } = playwright;
        const [osdbOwner, osdbAdmin, vortexOwner, vortexAdmin] = await Promise.all([
            HttpClient.signedIn(request, ACCOUNTS.osdbOwner),
            HttpClient.signedIn(request, ACCOUNTS.osdbAdmin),
            HttpClient.signedIn(request, ACCOUNTS.vortexOwner),
            HttpClient.signedIn(request, EXTRA_ACCOUNTS.vortexAdmin),
        ]);
        employee = await HttpClient.signedIn(request, ACCOUNTS.osdbEmployee);
        const [osdbIds, vortexIds] = await Promise.all([
            readCompanyIds(osdbOwner, osdbAdmin),
            readCompanyIds(vortexOwner, vortexAdmin),
        ]);
        osdb = { owner: osdbOwner, admin: osdbAdmin, ids: osdbIds, domain: '@osdb.io' };
        vortex = { owner: vortexOwner, admin: vortexAdmin, ids: vortexIds, domain: '@vortex.io' };
    });

    test.afterAll(async () => {
        await Promise.all(
            [osdb.owner, osdb.admin, vortex.owner, vortex.admin, employee].map(async (client) => client.dispose()),
        );
    });

    for (const [attackerName, victimName, companies] of [
        ['Vortex', 'OSDB', (): [Company, Company] => [vortex, osdb]],
        ['OSDB', 'Vortex', (): [Company, Company] => [osdb, vortex]],
    ] as const) {
        test(`every tenant route with an id: the ${attackerName} owner gets the unknown-id answer on ${victimName} ids`, async () => {
            const [attacker, victim] = companies();
            const routes = routesWith([...TENANT_ACCESS, ACCESS.OWN_SESSION]).filter(hasPathId);
            const before = await snapshotCompany(victim.owner, victim.admin, victim.ids);

            expect(routes.length).toBeGreaterThan(30);
            expect(await answersUnlikeUnknown(attacker, victim, routes)).toEqual([]);
            expect(await snapshotCompany(victim.owner, victim.admin, victim.ids)).toEqual(before);
        });
    }

    test('/employees/{employeeId}/reviews/{reviewId}: another company’s review answers 404', async () => {
        const reviewRoutes = routesWith(ADMIN_ACCESS).filter((route) => route.path.endsWith('{reviewId}'));

        for (const route of reviewRoutes) {
            const path = fillPath(route, { ...vortex.ids, reviewId: osdb.ids.reviewId });
            expect.soft((await callRoute(vortex.owner, route, path)).status, routeName(route)).toBe(404);
        }
        const own = await osdb.owner.get(`/api/v1/employees/${osdb.ids.employeeId}/reviews/${osdb.ids.reviewId}`);
        expect(own.status).toBe(200);
    });

    for (const [viewer, other, companies] of [
        ['OSDB', 'Vortex', (): [Company, Company] => [osdb, vortex]],
        ['Vortex', 'OSDB', (): [Company, Company] => [vortex, osdb]],
    ] as const) {
        test(`every list an ${viewer} owner and admin read shows no ${other} row`, async () => {
            const [mine, theirs] = companies();
            const foreignIds = await fingerprint(theirs);
            expect(foreignIds.length).toBeGreaterThan(20);

            for (const reader of [mine.owner, mine.admin]) {
                for (const path of listPaths(mine.ids)) {
                    const result = await reader.get(path);
                    const text = JSON.stringify(result.body);
                    expect.soft(result.status, path).toBe(200);
                    expect.soft(text, path).not.toContain(theirs.domain);
                    expect
                        .soft(
                            foreignIds.filter((id) => text.includes(id)),
                            path,
                        )
                        .toEqual([]);
                }
            }
        });
    }

    test('every list an OSDB employee reads shows no Vortex row', async () => {
        const foreignIds = await fingerprint(vortex);

        for (const path of [
            '/api/v1/time-off/requests?size=100',
            '/api/v1/time-off/balances',
            `/api/v1/time-off/calendar?month=${MONTH}&size=100`,
            `/api/v1/holidays?year=${TODAY.slice(0, 4)}`,
            '/api/v1/notifications?size=100',
            '/api/v1/organisation',
            '/api/v1/auth/security-log?size=100',
            '/api/v1/tasks',
            '/api/v1/tasks/assigned',
        ]) {
            const result = await employee.get(path);
            const text = JSON.stringify(result.body);
            expect.soft(result.status, path).toBe(200);
            expect.soft(text, path).not.toContain(vortex.domain);
            expect
                .soft(
                    foreignIds.filter((id) => text.includes(id)),
                    path,
                )
                .toEqual([]);
        }
    });
});
