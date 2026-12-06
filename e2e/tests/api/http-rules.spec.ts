import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import {
    addAdministrator,
    type ApiError,
    cookieValue,
    firstPositionId,
    hireRequest,
    okBody,
    OSDB_DOMAIN,
    setCookie,
    XSRF_COOKIE,
} from '../../support/auth-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';

const LOGIN = '/api/v1/auth/login';
const ME = '/api/v1/auth/me';
const PROFILE = '/api/v1/auth/profile';
const EMPLOYEES = '/api/v1/employees';
const BODY_LIMIT_BYTES = 1024 * 1024;

interface Hired {
    id: string;
    temporaryPassword: string | null;
}

const countEmployeesNamed = async (admin: HttpClient, lastName: string): Promise<number> =>
    okBody(await admin.get<{ totalElements: number }>(`${EMPLOYEES}?search=${encodeURIComponent(lastName)}`))
        .totalElements;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('CSRF double-submit', () => {
    test('a change without the X-XSRF-TOKEN header is refused and has no effect', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const admin = await httpAs(await addAdministrator(owner));
        const rename = { firstName: 'Forged', lastName: 'Request' };

        const put = await admin.put<ApiError>(PROFILE, rename, { withoutCsrf: true });
        expect(put.status).toBe(403);
        expect(put.body.error).toBe('FORBIDDEN');
        const forged = await admin.put<ApiError>(PROFILE, rename, {
            withoutCsrf: true,
            headers: { 'X-XSRF-TOKEN': 'not-the-token' },
        });
        expect(forged.status).toBe(403);
        expect(okBody(await admin.get<{ firstName: string }>(ME)).firstName).toBe('Robin');

        const logout = await admin.post<ApiError>('/api/v1/auth/logout', undefined, { withoutCsrf: true });
        expect(logout.status).toBe(403);
        const endOthers = await admin.delete<ApiError>('/api/v1/auth/sessions', undefined, { withoutCsrf: true });
        expect(endOthers.status).toBe(403);
        expect((await admin.get(ME)).status).toBe(200);
    });

    test("another session's token does not pass", async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const account = await addAdministrator(owner);
        const first = await httpAs(account);
        const second = await visitor.post(LOGIN, { email: account.email, password: account.password });
        const foreignToken = cookieValue(setCookie(second.headers, XSRF_COOKIE));
        expect(foreignToken).toBeTruthy();

        const refused = await first.put<ApiError>(
            PROFILE,
            { firstName: 'Cross', lastName: 'Session' },
            { withoutCsrf: true, headers: { 'X-XSRF-TOKEN': foreignToken } },
        );
        expect(refused.status).toBe(403);
        expect(okBody(await first.get<{ firstName: string }>(ME)).firstName).toBe('Robin');
    });

    test('reads and the sign-in itself need no token', async ({ visitor }) => {
        const login = await visitor.post(
            LOGIN,
            { email: ACCOUNTS.osdbEmployee.email, password: ACCOUNTS.osdbEmployee.password },
            { withoutCsrf: true },
        );
        expect(login.status).toBe(200);
        expect((await visitor.get(ME)).status).toBe(200);
    });
});

test.describe('Request bodies', () => {
    test('only JSON bodies are accepted', async ({ visitor, httpAs }) => {
        const credentials = `email=${ACCOUNTS.osdbAdmin.email}&password=${ACCOUNTS.osdbAdmin.password}`;
        const form = await visitor.post<ApiError>(LOGIN, credentials, {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
        expect(form.status).toBe(415);
        expect(form.body.error).toBe('UNSUPPORTED_MEDIA_TYPE');
        const text = await visitor.post<ApiError>(
            LOGIN,
            JSON.stringify({ email: ACCOUNTS.osdbAdmin.email, password: ACCOUNTS.osdbAdmin.password }),
            { headers: { 'Content-Type': 'text/plain' } },
        );
        expect(text.status).toBe(415);
        expect((await visitor.get(ME)).status).toBe(401);

        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const admin = await httpAs(await addAdministrator(owner));
        const put = await admin.put<ApiError>(PROFILE, 'firstName=Plain&lastName=Text', {
            headers: { 'Content-Type': 'text/plain' },
        });
        expect(put.status).toBe(415);
        expect(okBody(await admin.get<{ firstName: string }>(ME)).firstName).toBe('Robin');
    });

    test('a malformed or oversized body is refused before any handler', async ({ visitor }) => {
        const malformed = await visitor.post<ApiError>(LOGIN, '{"email": "a@b.co", "password":', {
            headers: { 'Content-Type': 'application/json' },
        });
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toBe('MALFORMED_REQUEST');

        const oversized = await visitor.post<ApiError>(LOGIN, {
            email: ACCOUNTS.osdbAdmin.email,
            password: 'x'.repeat(BODY_LIMIT_BYTES + 1),
        });
        expect(oversized.status).toBe(413);
        expect(oversized.body.error).toBe('PAYLOAD_TOO_LARGE');
    });

    test('every error shares one shape; an unknown route is a 404', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const missing = await admin.get<ApiError>('/api/v1/no-such-thing');
        expect(missing.status).toBe(404);
        expect(missing.body).toMatchObject({ status: 404, error: 'RESOURCE_NOT_FOUND', path: '/api/v1/no-such-thing' });
        expect(missing.body.message).toBeTruthy();
        expect(missing.body.traceId).toBeTruthy();
    });
});

test.describe('Idempotency-Key', () => {
    test('a side-effecting POST without a valid key is refused and creates nothing', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const person = newPerson(OSDB_DOMAIN);
        const body = hireRequest(person, await firstPositionId(owner));

        const missing = await owner.post<ApiError>(EMPLOYEES, body);
        expect(missing.status).toBe(400);
        expect(missing.body.error).toBe('INVALID_PARAMETER');
        expect(missing.body.message).toContain('Idempotency-Key');
        const notUuid = await owner.post<ApiError>(EMPLOYEES, body, { idempotencyKey: 'retry-1' });
        expect(notUuid.status).toBe(400);
        expect(notUuid.body.error).toBe('INVALID_PARAMETER');
        expect(await countEmployeesNamed(owner, person.lastName)).toBe(0);
    });

    test('a retry with the same key replays the answer without a second effect', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const person = newPerson(OSDB_DOMAIN);
        const body = hireRequest(person, await firstPositionId(owner));
        const key = randomUUID();

        const first = okBody(await owner.post<Hired>(EMPLOYEES, body, { idempotencyKey: key }));
        const retry = await owner.post<Hired>(EMPLOYEES, body, { idempotencyKey: key });
        expect(retry.status).toBe(200);
        expect(retry.body.id).toBe(first.id);
        expect(first.temporaryPassword).toBeTruthy();
        expect(retry.body.temporaryPassword).toBeNull();
        expect(await countEmployeesNamed(owner, person.lastName)).toBe(1);

        const upperCase = await owner.post<Hired>(EMPLOYEES, body, { idempotencyKey: key.toUpperCase() });
        expect(upperCase.body.id).toBe(first.id);
        expect(await countEmployeesNamed(owner, person.lastName)).toBe(1);
    });

    test('the same key with another body is refused', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const positionId = await firstPositionId(owner);
        const person = newPerson(OSDB_DOMAIN);
        const other = newPerson(OSDB_DOMAIN);
        const key = randomUUID();
        expect((await owner.post(EMPLOYEES, hireRequest(person, positionId), { idempotencyKey: key })).status).toBe(
            200,
        );

        const reused = await owner.post<ApiError>(EMPLOYEES, hireRequest(other, positionId), { idempotencyKey: key });
        expect(reused.status).toBe(409);
        expect(reused.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(await countEmployeesNamed(owner, other.lastName)).toBe(0);
    });

    test("a key is the caller's own: another admin's request with it is a new operation", async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const positionId = await firstPositionId(owner);
        const key = randomUUID();
        const byOwner = okBody(
            await owner.post<Hired>(EMPLOYEES, hireRequest(newPerson(OSDB_DOMAIN), positionId), {
                idempotencyKey: key,
            }),
        );
        const person = newPerson(OSDB_DOMAIN);
        const byAdmin = okBody(
            await admin.post<Hired>(EMPLOYEES, hireRequest(person, positionId), { idempotencyKey: key }),
        );
        expect(byAdmin.id).not.toBe(byOwner.id);
        expect(byAdmin.temporaryPassword).toBeTruthy();
        expect(await countEmployeesNamed(owner, person.lastName)).toBe(1);
    });
});
