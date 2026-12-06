import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { type ApiError, hireEmployee, okBody, SESSION_COOKIE, setCookie } from '../../support/auth-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';

const SESSIONS = '/api/v1/auth/sessions';
const PASSWORD = '/api/v1/auth/password';
const ME = '/api/v1/auth/me';
const MAX_SESSIONS = 10;
const NEW_PASSWORD = 'Brand-New-Secret-77!';

interface Session {
    id: string;
    clientType: string;
    ip: string | null;
    userAgent: string | null;
    createdAt: string;
    lastSeenAt: string;
}

interface Sessions {
    current: Session | null;
    others: { content: Session[]; totalElements: number };
}

const sessionsOf = async (client: HttpClient, query = ''): Promise<Sessions> =>
    okBody(await client.get<Sessions>(`${SESSIONS}${query}`));

const securityActions = async (client: HttpClient, category: string): Promise<string[]> =>
    okBody(
        await client.get<{ content: { action: string }[] }>(`/api/v1/auth/security-log?category=${category}`),
    ).content.map((event) => event.action);

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Sessions', () => {
    test('lists this session apart from the others, most recent first and paged', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const second = await httpAs(employee);
        const third = await httpAs(employee);

        const sessions = await sessionsOf(third);
        expect(sessions.current).toMatchObject({ clientType: 'WEB' });
        expect(sessions.current?.ip).toBeTruthy();
        expect(sessions.current?.userAgent).toBeTruthy();
        expect(sessions.others.totalElements).toBe(2);
        const [secondId, firstId] = [
            (await sessionsOf(second)).current?.id,
            (await sessionsOf(employee.client)).current?.id,
        ];
        expect(sessions.others.content.map((session) => session.id)).toEqual([secondId, firstId]);
        expect(sessions.others.content.map((session) => session.id)).not.toContain(sessions.current?.id);

        const page = await sessionsOf(third, '?page=1&size=1');
        expect(page.others.totalElements).toBe(2);
        expect(page.others.content.map((session) => session.id)).toEqual([firstId]);

        const badSort = await third.get<ApiError>(`${SESSIONS}?sort=ip,asc`);
        expect(badSort.status).toBe(400);
        expect(badSort.body.error).toBe('INVALID_PARAMETER');
    });

    test('ending another session signs that browser out and is logged', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const laptop = await httpAs(employee);
        const laptopId = (await sessionsOf(laptop)).current?.id ?? '';

        expect((await employee.client.delete(`${SESSIONS}/${laptopId}`)).status).toBe(204);
        const ended = await laptop.get<ApiError>(ME);
        expect(ended.status).toBe(401);
        expect(ended.body.error).toBe('SESSION_EXPIRED');
        expect((await sessionsOf(employee.client)).others.totalElements).toBe(0);
        expect(await securityActions(employee.client, 'SESSIONS')).toEqual(['auth.session_ended']);
        expect((await employee.client.get(ME)).status).toBe(200);
    });

    test('ending this session signs out here and clears the cookie', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const observer = await httpAs(employee);
        const currentId = (await sessionsOf(employee.client)).current?.id ?? '';

        const ended = await employee.client.delete(`${SESSIONS}/${currentId}`);
        expect(ended.status).toBe(204);
        expect(setCookie(ended.headers, SESSION_COOKIE)).toMatch(/Expires=Thu, 01 Jan 1970/);
        expect((await employee.client.get(ME)).status).toBe(401);
        expect((await sessionsOf(observer)).others.totalElements).toBe(0);
        expect(await securityActions(observer, 'SIGN_INS')).toContain('auth.signed_out');
    });

    test("someone else's session cannot be ended, and a bad id names the parameter", async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const victim = await hireEmployee(owner, httpAs);
        const attacker = await hireEmployee(owner, httpAs);
        const victimSessionId = (await sessionsOf(victim.client)).current?.id ?? '';

        const foreign = await attacker.client.delete<ApiError>(`${SESSIONS}/${victimSessionId}`);
        expect(foreign.status).toBe(403);
        expect(foreign.body.error).toBe('FORBIDDEN');
        const vortex = await httpAs(ACCOUNTS.vortexOwner);
        expect((await vortex.delete<ApiError>(`${SESSIONS}/${victimSessionId}`)).status).toBe(403);
        expect((await victim.client.get(ME)).status).toBe(200);

        expect((await attacker.client.delete<ApiError>(`${SESSIONS}/${randomUUID()}`)).status).toBe(403);
        const malformed = await attacker.client.delete<ApiError>(`${SESSIONS}/not-a-uuid`);
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toBe('INVALID_PARAMETER');
    });

    test('signing out everywhere else keeps only this session', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const others = [await httpAs(employee), await httpAs(employee)];

        expect((await employee.client.delete(SESSIONS)).status).toBe(204);
        for (const other of others) {
            expect((await other.get<ApiError>(ME)).body.error).toBe('SESSION_EXPIRED');
        }
        expect((await sessionsOf(employee.client)).others.totalElements).toBe(0);
        expect(await securityActions(employee.client, 'SESSIONS')).toEqual(['auth.other_sessions_ended']);

        expect((await employee.client.delete(SESSIONS)).status).toBe(204);
        expect(await securityActions(employee.client, 'SESSIONS')).toEqual(['auth.other_sessions_ended']);
    });

    test('an eleventh sign-in ends the least recently used session', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const clients = [employee.client];
        for (let signIn = 2; signIn <= MAX_SESSIONS; signIn += 1) {
            clients.push(await httpAs(employee));
        }
        expect((await sessionsOf(employee.client)).others.totalElements).toBe(MAX_SESSIONS - 1);
        expect(await securityActions(employee.client, 'SESSIONS')).toEqual([]);

        const newest = await httpAs(employee);
        const evicted = await employee.client.get<ApiError>(ME);
        expect(evicted.status).toBe(401);
        expect(evicted.body.error).toBe('SESSION_EXPIRED');
        for (const client of clients.slice(1)) {
            expect((await client.get(ME)).status).toBe(200);
        }
        expect((await sessionsOf(newest)).others.totalElements).toBe(MAX_SESSIONS - 1);
        expect(await securityActions(newest, 'SESSIONS')).toEqual(['auth.session_evicted']);
    });

    test('a visitor has no sessions to list or end', async ({ visitor }) => {
        expect((await visitor.get<ApiError>(SESSIONS)).body.error).toBe('UNAUTHORIZED');
        expect((await visitor.delete(SESSIONS)).status).toBe(401);
        expect((await visitor.delete(`${SESSIONS}/${randomUUID()}`)).status).toBe(401);
    });
});

test.describe('Password change', () => {
    test('a wrong current password is refused on its field and changes nothing', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const refused = await employee.client.put<ApiError>(PASSWORD, {
            currentPassword: 'Not-My-Password-1!',
            newPassword: NEW_PASSWORD,
        });
        expect(refused.status).toBe(422);
        expect(refused.body.error).toBe('BUSINESS_RULE_VIOLATION');
        expect(refused.body.details?.map((detail) => detail.field)).toEqual(['currentPassword']);
        expect((await employee.client.get(ME)).status).toBe(200);
        const login = { email: employee.email, password: employee.password };
        expect((await visitor.post('/api/v1/auth/login', login)).status).toBe(200);
        expect(await securityActions(employee.client, 'PASSWORD')).toEqual([]);
    });

    test('the new password must meet every rule, each failure naming newPassword', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const weakPasswords = [
            'Short-1!',
            'all-lower-case-1!',
            'ALL-UPPER-CASE-1!',
            'No-Digits-Here!',
            'NoSymbols12345',
        ];
        for (const newPassword of weakPasswords) {
            const refused = await employee.client.put<ApiError>(PASSWORD, {
                currentPassword: employee.password,
                newPassword,
            });
            expect(refused.status, newPassword).toBe(400);
            expect(refused.body.error).toBe('VALIDATION_FAILED');
            expect(refused.body.details?.map((detail) => detail.field)).toEqual(['newPassword']);
        }
    });

    test('the new password must differ from the current one', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const same = await employee.client.put<ApiError>(PASSWORD, {
            currentPassword: employee.password,
            newPassword: employee.password,
        });
        expect(same.status).toBe(422);
        expect(same.body.error).toBe('BUSINESS_RULE_VIOLATION');
        expect(same.body.details?.map((detail) => detail.field)).toEqual(['newPassword']);
    });

    test('a change ends every other session, keeps this browser signed in and is logged', async ({
        visitor,
        httpAs,
    }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const phone = await httpAs(employee);

        const changed = await employee.client.put(PASSWORD, {
            currentPassword: employee.password,
            newPassword: NEW_PASSWORD,
        });
        expect(changed.status).toBe(204);
        expect(setCookie(changed.headers, SESSION_COOKIE)).toMatch(/HttpOnly/);
        expect((await employee.client.get(ME)).status).toBe(200);
        expect((await phone.get<ApiError>(ME)).body.error).toBe('SESSION_EXPIRED');
        expect((await sessionsOf(employee.client)).others.totalElements).toBe(0);
        expect(await securityActions(employee.client, 'PASSWORD')).toEqual(['auth.password_changed']);

        const oldLogin = { email: employee.email, password: employee.password };
        expect((await visitor.post<ApiError>('/api/v1/auth/login', oldLogin)).body.error).toBe('INVALID_CREDENTIALS');
        const newLogin = { email: employee.email, password: NEW_PASSWORD };
        expect((await visitor.post('/api/v1/auth/login', newLogin)).status).toBe(200);
    });

    test('five attempts in a row use up the budget', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const wrong = { currentPassword: 'Not-My-Password-1!', newPassword: NEW_PASSWORD };
        for (let attempt = 1; attempt <= 5; attempt += 1) {
            expect((await employee.client.put(PASSWORD, wrong)).status, `attempt ${attempt}`).toBe(422);
        }
        const limited = await employee.client.put<ApiError>(PASSWORD, {
            currentPassword: employee.password,
            newPassword: NEW_PASSWORD,
        });
        expect(limited.status).toBe(429);
        expect(limited.body.error).toBe('RATE_LIMIT_EXCEEDED');
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        expect(await securityActions(employee.client, 'PASSWORD')).toEqual([]);
    });

    test('a visitor cannot change a password', async ({ visitor }) => {
        const refused = await visitor.put<ApiError>(PASSWORD, { currentPassword: 'x', newPassword: NEW_PASSWORD });
        expect(refused.status).toBe(401);
        expect(refused.body.error).toBe('UNAUTHORIZED');
    });
});
