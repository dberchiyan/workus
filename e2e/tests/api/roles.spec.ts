import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { HttpClient } from '../../support/http.ts';
import {
    ACCESS,
    callRoute,
    errorCode,
    fillPath,
    type PathIds,
    readCompanyIds,
    type Route,
    routeName,
    routesWith,
    snapshotCompany,
    TENANT_ACCESS,
} from '../../support/policy-helpers.ts';

const TODAY = todayIso();

/** Read-only queries the GET routes need, so a passing policy answers 200 rather than a validation error. */
const QUERIES: Readonly<Record<string, string>> = {
    '/api/v1/time-off/calendar': `?month=${TODAY.slice(0, 7)}`,
    '/api/v1/holidays': `?year=${TODAY.slice(0, 4)}`,
    '/api/v1/dashboard/admin/requests': `?from=${TODAY}T00:00:00.000Z&to=${addDays(TODAY, 1)}T00:00:00.000Z`,
    '/api/v1/dashboard/admin/reviews': `?from=${TODAY}&to=${TODAY}`,
    '/api/v1/dashboard/admin/birthdays': `?from=${TODAY}&to=${TODAY}`,
    '/api/v1/insights': `?year=${TODAY.slice(0, 4)}`,
};

const readable = (routes: Route[]): Route[] => routes.filter((route) => route.method === 'GET');

test.describe('API roles', () => {
    let owner: HttpClient;
    let admin: HttpClient;
    let employee: HttpClient;
    let platformAdmin: HttpClient;
    let vortexOwner: HttpClient;
    let ids: PathIds;

    test.beforeAll(async ({ playwright }) => {
        resetRateLimits();
        const { request } = playwright;
        [owner, admin, employee, platformAdmin, vortexOwner] = await Promise.all([
            HttpClient.signedIn(request, ACCOUNTS.osdbOwner),
            HttpClient.signedIn(request, ACCOUNTS.osdbAdmin),
            HttpClient.signedIn(request, ACCOUNTS.osdbEmployee),
            HttpClient.signedIn(request, ACCOUNTS.platformAdmin),
            HttpClient.signedIn(request, ACCOUNTS.vortexOwner),
        ]);
        ids = await readCompanyIds(owner, admin);
    });

    test.afterAll(async () => {
        await Promise.all([owner, admin, employee, platformAdmin, vortexOwner].map(async (client) => client.dispose()));
    });

    /** Calls every route as the caller on the company's real ids; lists each answer that is not 403 FORBIDDEN. */
    const answersOtherThanForbidden = async (caller: HttpClient, routes: Route[]): Promise<string[]> => {
        const answers: string[] = [];
        for (const route of routes) {
            const result = await callRoute(caller, route, fillPath(route, ids));
            if (result.status !== 403 || errorCode(result) !== 'FORBIDDEN') {
                answers.push(`${routeName(route)} → ${result.status} ${JSON.stringify(errorCode(result))}`);
            }
        }
        return answers;
    };

    test('every admin, owner and decision route: an employee gets 403 on their own company’s ids', async () => {
        const before = await snapshotCompany(owner, admin, ids);

        expect(
            await answersOtherThanForbidden(employee, routesWith([ACCESS.ADMIN, ACCESS.OWNER, ACCESS.RESPONSIBLE])),
        ).toEqual([]);
        expect(await snapshotCompany(owner, admin, ids)).toEqual(before);
    });

    test('every owner-only route (company name, administrators, role change, billing): an admin gets 403', async () => {
        const me = await admin.get<{ id: string }>('/api/v1/auth/me');
        const ownerRoutes = routesWith([ACCESS.OWNER]);
        expect(ownerRoutes.map(routeName)).toEqual([
            'PUT /api/v1/organisation',
            'POST /api/v1/organisation/administrators',
            'PUT /api/v1/organisation/administrators/{userId}/role',
            'GET /api/v1/billing',
            'POST /api/v1/billing/checkout-sessions',
            'PUT /api/v1/billing/plan',
            'POST /api/v1/billing/portal-sessions',
            'POST /api/v1/billing/sync',
        ]);

        const before = await snapshotCompany(owner, admin, ids);

        expect(await answersOtherThanForbidden(admin, ownerRoutes)).toEqual([]);
        expect(await snapshotCompany(owner, admin, ids)).toEqual(before);
        const promoteSelf = ownerRoutes.filter((route) => route.path.endsWith('/role'));
        for (const route of promoteSelf) {
            const result = await callRoute(admin, route, fillPath(route, { ...ids, userId: me.body.id }));
            expect(result.status).toBe(403);
        }
    });

    test('every tenant route: the platform admin gets 403', async () => {
        const before = await snapshotCompany(owner, admin, ids);

        expect(await answersOtherThanForbidden(platformAdmin, routesWith(TENANT_ACCESS))).toEqual([]);
        expect(await snapshotCompany(owner, admin, ids)).toEqual(before);
    });

    test('GET /auth/me, /auth/sessions, /auth/security-log: the platform admin reads their own account', async () => {
        for (const route of readable(routesWith([ACCESS.ACCOUNT]))) {
            expect.soft((await platformAdmin.get(route.path)).status, routeName(route)).toBe(200);
        }
    });

    test('every platform route: an employee, an admin and the owners of both companies get 403', async () => {
        const companies = await platformAdmin.get<{ content: { id: string; status: string }[] }>(
            '/api/v1/platform/organisations?status=ACTIVE',
        );
        const routes = routesWith([ACCESS.PLATFORM]);

        for (const caller of [employee, admin, owner, vortexOwner]) {
            for (const route of routes) {
                const result = await callRoute(caller, route, fillPath(route, ids));
                expect.soft(result.status, routeName(route)).toBe(403);
            }
        }
        const after = await platformAdmin.get<{ content: { id: string; status: string }[] }>(
            '/api/v1/platform/organisations?status=ACTIVE',
        );
        expect(after.body.content).toEqual(companies.body.content);
    });

    test('every GET route a member may use: the employee reads it', async () => {
        for (const route of readable(routesWith([ACCESS.MEMBER]))) {
            const result = await employee.get(`${route.path}${QUERIES[route.path] ?? ''}`);
            expect.soft(result.status, routeName(route)).toBe(200);
        }
    });

    test('every admin GET route: an admin reads it on the company’s ids, and the owner reads billing', async () => {
        for (const route of readable(routesWith([ACCESS.ADMIN]))) {
            const result = await admin.get(`${fillPath(route, ids)}${QUERIES[route.path] ?? ''}`);
            expect.soft(result.status, routeName(route)).toBe(200);
        }
        expect((await owner.get('/api/v1/billing')).status).toBe(200);
    });
});
