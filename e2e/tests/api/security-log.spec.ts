import { ACCOUNTS } from '../../support/accounts.ts';
import { addAdministrator, type ApiError, hireEmployee, okBody } from '../../support/auth-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';

const LOG = '/api/v1/auth/security-log';
const LOGIN = '/api/v1/auth/login';
const WRONG_PASSWORD = 'Wrong-Password-9!';
const LAPTOP_AGENT = 'Mozilla/5.0 (Macintosh) WorkusTestBrowser/120.0';
const LAPTOP_UPDATED_AGENT = 'Mozilla/5.0 (Macintosh) WorkusTestBrowser/131.4';
const PHONE_AGENT = 'Mozilla/5.0 (iPhone) WorkusTestPhone/17.1';

interface SecurityEvent {
    id: string;
    action: string;
    occurredAt: string;
    ip: string | null;
    userAgent: string | null;
    isNewDevice: boolean;
}

interface SecurityLog {
    content: SecurityEvent[];
    totalElements: number;
}

const logOf = async (client: HttpClient, query = ''): Promise<SecurityLog> =>
    okBody(await client.get<SecurityLog>(`${LOG}${query}`));

const actionsOf = (log: SecurityLog): string[] => log.content.map((event) => event.action);

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Security log', () => {
    test('sign-ins are listed newest first; a browser update is not a new device', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const login = { email: employee.email, password: employee.password };
        for (const agent of [LAPTOP_AGENT, LAPTOP_UPDATED_AGENT, PHONE_AGENT, LAPTOP_AGENT]) {
            expect((await visitor.post(LOGIN, login, { headers: { 'User-Agent': agent } })).status).toBe(200);
        }

        const log = await logOf(visitor, '?category=SIGN_INS');
        expect(log.totalElements).toBe(5);
        expect(log.content.map((event) => [event.userAgent, event.isNewDevice])).toEqual([
            [LAPTOP_AGENT, false],
            [PHONE_AGENT, true],
            [LAPTOP_UPDATED_AGENT, false],
            [LAPTOP_AGENT, true],
            [expect.any(String), true],
        ]);
        expect(new Set(actionsOf(log))).toEqual(new Set(['auth.signed_in']));
        for (const event of log.content) {
            expect(event.ip).toBeTruthy();
            expect(Date.parse(event.occurredAt)).not.toBeNaN();
        }
        const instants = log.content.map((event) => Date.parse(event.occurredAt));
        expect(instants).toEqual([...instants].sort((left, right) => right - left));
    });

    test('each category holds only its own events', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const laptop = await httpAs(employee);
        const laptopId = okBody(await laptop.get<{ current: { id: string } }>('/api/v1/auth/sessions')).current.id;
        expect((await visitor.post(LOGIN, { email: employee.email, password: WRONG_PASSWORD })).status).toBe(401);
        expect((await employee.client.delete(`/api/v1/auth/sessions/${laptopId}`)).status).toBe(204);
        const reset = okBody(
            await owner.post<{ temporaryPassword: string }>(
                `/api/v1/employees/${employee.employeeId}/password-reset`,
                undefined,
                { idempotencyKey: true },
            ),
        );
        const reader = await httpAs({ email: employee.email, password: reset.temporaryPassword });

        expect(actionsOf(await logOf(reader, '?category=FAILED'))).toEqual(['auth.sign_in_failed']);
        expect(actionsOf(await logOf(reader, '?category=PASSWORD'))).toEqual(['auth.password_reset']);
        expect(actionsOf(await logOf(reader, '?category=SESSIONS'))).toEqual(['auth.session_ended']);
        expect(actionsOf(await logOf(reader, '?category=SIGN_INS'))).toEqual([
            'auth.signed_in',
            'auth.signed_in',
            'auth.signed_in',
        ]);
        expect(actionsOf(await logOf(reader))).toEqual([
            'auth.signed_in',
            'auth.password_reset',
            'auth.session_ended',
            'auth.sign_in_failed',
            'auth.signed_in',
            'auth.signed_in',
        ]);
    });

    test('pages walk the whole log without gaps or repeats', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        await httpAs(employee);
        await httpAs(employee);

        const whole = await logOf(employee.client);
        expect(whole.totalElements).toBe(3);
        const first = await logOf(employee.client, '?page=0&size=2');
        const second = await logOf(employee.client, '?page=1&size=2');
        expect(first.totalElements).toBe(3);
        expect([...first.content, ...second.content].map((event) => event.id)).toEqual(
            whole.content.map((event) => event.id),
        );
        const oldestFirst = await logOf(employee.client, '?sort=occurredAt,asc');
        expect(oldestFirst.content.map((event) => event.id)).toEqual(whole.content.map((event) => event.id).reverse());
    });

    test('bad filters name what is wrong', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const category = await admin.get<ApiError>(`${LOG}?category=EVERYTHING`);
        expect(category.status).toBe(400);
        expect(category.body.error).toBe('VALIDATION_FAILED');
        expect(category.body.details?.map((detail) => detail.field)).toEqual(['category']);
        const sort = await admin.get<ApiError>(`${LOG}?sort=action,asc`);
        expect(sort.status).toBe(400);
        expect(sort.body.error).toBe('INVALID_PARAMETER');
        expect((await admin.get<ApiError>(`${LOG}?size=0`)).body.error).toBe('INVALID_PARAMETER');
    });

    test("the log is the caller's own; nobody else's events and nothing but sign-in security", async ({
        visitor,
        httpAs,
    }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const someone = await hireEmployee(owner, httpAs);
        const reader = await hireEmployee(owner, httpAs);
        expect((await visitor.post(LOGIN, { email: someone.email, password: WRONG_PASSWORD })).status).toBe(401);
        const admin = await httpAs(await addAdministrator(owner));
        expect((await admin.put('/api/v1/auth/profile', { firstName: 'Renamed', lastName: 'Admin' })).status).toBe(204);

        expect(actionsOf(await logOf(reader.client))).toEqual(['auth.signed_in']);
        expect(actionsOf(await logOf(admin))).toEqual(['auth.signed_in']);
        const anonymous = await visitor.get<ApiError>(LOG);
        expect(anonymous.status).toBe(401);
        expect(anonymous.body.error).toBe('UNAUTHORIZED');
    });
});
