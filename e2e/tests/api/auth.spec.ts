import { ACCOUNTS } from '../../support/accounts.ts';
import { ApiSession } from '../../support/api.ts';
import {
    addAdministrator,
    type ApiError,
    cookieValue,
    hireEmployee,
    okBody,
    SESSION_COOKIE,
    setCookie,
    XSRF_COOKIE,
} from '../../support/auth-helpers.ts';
import { todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { newCompanyName, newPerson, STRONG_PASSWORD } from '../../support/people.ts';

const LOGIN = '/api/v1/auth/login';
const ME = '/api/v1/auth/me';
const SESSION_IDLE_MINUTES = 60;
const SESSION_ABSOLUTE_SECONDS = 1440 * 60;

interface CurrentUser {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: string;
    organisation: {
        id: string;
        name: string;
        status: string;
        rejectionReason: string | null;
        billing: { plan: string; features: string[]; maxEmployees: number | null; graceEndsAt: string | null };
    };
    idleTimeoutMinutes: number;
    isDemoRestricted: boolean;
}

interface SecurityEvent {
    action: string;
}

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Sign-in', () => {
    test('answers the account and the same body as /auth/me', async ({ visitor }) => {
        const login = await visitor.post<CurrentUser>(LOGIN, {
            email: ACCOUNTS.osdbAdmin.email,
            password: ACCOUNTS.osdbAdmin.password,
        });
        expect(login.status).toBe(200);
        expect(login.body).toMatchObject({
            email: ACCOUNTS.osdbAdmin.email,
            firstName: 'Marcus',
            lastName: 'Reid',
            role: 'ADMIN',
            organisation: { name: 'OSDB', status: 'ACTIVE', rejectionReason: null },
            idleTimeoutMinutes: SESSION_IDLE_MINUTES,
            isDemoRestricted: false,
        });
        expect(login.body.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(login.body.organisation.billing.plan).toBe('BUSINESS');
        expect(login.body.organisation.billing.features.length).toBeGreaterThan(0);

        const me = await visitor.get<CurrentUser>(ME);
        expect(me.status).toBe(200);
        expect(me.body).toEqual(login.body);
    });

    test.fixme('the account is personal data and is never cached', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const me = await admin.get(ME);
        expect(me.status).toBe(200);
        expect(me.headers['cache-control']).toContain('no-store');
    });

    test('sets an HttpOnly session cookie and a readable CSRF cookie, both SameSite=Lax', async ({ visitor }) => {
        const login = await visitor.post(LOGIN, {
            email: ACCOUNTS.osdbEmployee.email,
            password: ACCOUNTS.osdbEmployee.password,
        });
        expect(login.status).toBe(200);
        const session = setCookie(login.headers, SESSION_COOKIE) ?? '';
        const xsrf = setCookie(login.headers, XSRF_COOKIE) ?? '';
        expect(session).toMatch(/; HttpOnly/);
        expect(session).toMatch(/; SameSite=Lax/);
        expect(session).toMatch(/; Path=\//);
        const maxAge = Number(/Max-Age=(\d+)/.exec(session)?.[1]);
        expect(maxAge).toBeGreaterThan(SESSION_ABSOLUTE_SECONDS - 5);
        expect(maxAge).toBeLessThanOrEqual(SESSION_ABSOLUTE_SECONDS);
        expect(cookieValue(session).length).toBeGreaterThanOrEqual(32);
        expect(xsrf).not.toMatch(/HttpOnly/);
        expect(xsrf).toMatch(/; SameSite=Lax/);
        expect(cookieValue(xsrf)).not.toBe(cookieValue(session));
    });

    test('takes the email in any letter case', async ({ visitor }) => {
        const login = await visitor.post<CurrentUser>(LOGIN, {
            email: ACCOUNTS.osdbEmployee.email.toUpperCase(),
            password: ACCOUNTS.osdbEmployee.password,
        });
        expect(login.status).toBe(200);
        expect(login.body.email).toBe(ACCOUNTS.osdbEmployee.email);
    });

    test('a wrong password answers exactly like an unknown email', async ({ visitor }) => {
        const wrongPassword = await visitor.post<ApiError>(LOGIN, {
            email: ACCOUNTS.vortexOwner.email,
            password: 'Not-The-Password-1!',
        });
        const unknownEmail = await visitor.post<ApiError>(LOGIN, {
            email: newPerson('nowhere.example').email,
            password: 'Not-The-Password-1!',
        });
        for (const result of [wrongPassword, unknownEmail]) {
            expect(result.status).toBe(401);
            expect(result.body.error).toBe('INVALID_CREDENTIALS');
            expect(result.body.details).toBeUndefined();
            expect(setCookie(result.headers, SESSION_COOKIE)).toBeUndefined();
        }
        expect(Object.keys(wrongPassword.body).sort()).toEqual(Object.keys(unknownEmail.body).sort());
        expect(wrongPassword.body.message).toBe(unknownEmail.body.message);
        expect((await visitor.get<ApiError>(ME)).body.error).toBe('UNAUTHORIZED');
    });

    test('validation names the field', async ({ visitor }) => {
        const missingEmail = await visitor.post<ApiError>(LOGIN, { password: 'whatever' });
        expect(missingEmail.status).toBe(400);
        expect(missingEmail.body.error).toBe('VALIDATION_FAILED');
        expect(missingEmail.body.details?.map((detail) => detail.field)).toEqual(['email']);

        const badEmail = await visitor.post<ApiError>(LOGIN, { email: 'not-an-email', password: 'whatever' });
        expect(badEmail.body.details?.map((detail) => detail.field)).toEqual(['email']);

        const emptyPassword = await visitor.post<ApiError>(LOGIN, { email: ACCOUNTS.osdbAdmin.email, password: '' });
        expect(emptyPassword.status).toBe(400);
        expect(emptyPassword.body.details?.map((detail) => detail.field)).toEqual(['password']);
    });

    test('signing in again in the same browser replaces its session', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const first = await visitor.post(LOGIN, { email: employee.email, password: employee.password });
        const firstToken = cookieValue(setCookie(first.headers, SESSION_COOKIE));
        const second = await visitor.post(LOGIN, { email: employee.email, password: employee.password });
        expect(second.status).toBe(200);
        expect(cookieValue(setCookie(second.headers, SESSION_COOKIE))).not.toBe(firstToken);

        const sessions = await employee.client.get<{ others: { totalElements: number } }>('/api/v1/auth/sessions');
        expect(sessions.body.others.totalElements).toBe(1);
        const replayed = await visitor.get<ApiError>(ME, { headers: { Cookie: `${SESSION_COOKIE}=${firstToken}` } });
        expect(replayed.status).toBe(401);
        expect(replayed.body.error).toBe('SESSION_EXPIRED');
    });

    test('five wrong passwords lock the account for this address', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const wrong = { email: employee.email, password: 'Wrong-Password-9!' };
        for (let attempt = 1; attempt <= 5; attempt += 1) {
            const result = await visitor.post<ApiError>(LOGIN, wrong);
            expect(result.status, `attempt ${attempt}`).toBe(401);
            expect(result.body.error).toBe('INVALID_CREDENTIALS');
        }

        const locked = await visitor.post<ApiError>(LOGIN, { email: employee.email, password: employee.password });
        expect(locked.status).toBe(429);
        expect(locked.body.error).toBe('RATE_LIMIT_EXCEEDED');
        expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
        expect(setCookie(locked.headers, SESSION_COOKIE)).toBeUndefined();

        const failed = okBody(
            await employee.client.get<{ content: SecurityEvent[] }>('/api/v1/auth/security-log?category=FAILED'),
        );
        expect(failed.content.map((event) => event.action)).toEqual([
            'auth.sign_in_locked',
            ...Array<string>(5).fill('auth.sign_in_failed'),
        ]);
    });

    test('a successful sign-in gives the address a fresh budget', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const wrong = { email: employee.email, password: 'Wrong-Password-9!' };
        for (let attempt = 1; attempt <= 4; attempt += 1) {
            expect((await visitor.post(LOGIN, wrong)).status).toBe(401);
        }
        expect((await visitor.post(LOGIN, { email: employee.email, password: employee.password })).status).toBe(200);
        for (let attempt = 1; attempt <= 4; attempt += 1) {
            expect((await visitor.post(LOGIN, wrong)).status, `attempt ${attempt} after the reset`).toBe(401);
        }
        expect((await visitor.post(LOGIN, { email: employee.email, password: employee.password })).status).toBe(200);
    });

    test('a person whose employment ended is refused and signed out', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const profile = okBody(await owner.get<{ version: number }>(`/api/v1/employees/${employee.employeeId}`));
        const termination = await owner.put(`/api/v1/employees/${employee.employeeId}/termination`, {
            terminatedAt: todayIso(),
            reason: 'RESIGNATION',
            version: profile.version,
        });
        expect(termination.status).toBe(204);

        expect((await employee.client.get<ApiError>(ME)).body.error).toBe('SESSION_EXPIRED');
        const refused = await visitor.post<ApiError>(LOGIN, { email: employee.email, password: employee.password });
        expect(refused.status).toBe(403);
        expect(refused.body.error).toBe('ACCESS_ENDED');
        expect(setCookie(refused.headers, SESSION_COOKIE)).toBeUndefined();
        const wrong = await visitor.post<ApiError>(LOGIN, { email: employee.email, password: 'Wrong-Password-9!' });
        expect(wrong.status).toBe(401);
        expect(wrong.body.error).toBe('INVALID_CREDENTIALS');

        const log = okBody(
            await owner.get<{ content: SecurityEvent[] }>(`/api/v1/employees/${employee.employeeId}/security-log`),
        );
        expect(log.content.map((event) => event.action).slice(0, 3)).toEqual([
            'auth.sign_in_failed',
            'auth.sign_in_refused',
            'auth.sessions_ended_on_termination',
        ]);
    });

    test('an owner whose company waits for approval reaches only their account', async ({ visitor }) => {
        const owner = newPerson('waiting.example');
        const companyName = newCompanyName();
        const registration = await visitor.post<{ name: string }>('/api/v1/registrations', {
            organisationName: companyName,
            firstName: owner.firstName,
            lastName: owner.lastName,
            email: owner.email,
            password: STRONG_PASSWORD,
        });
        expect(registration.status).toBe(200);
        expect(registration.body.name).toBe(companyName);

        const me = await visitor.get<CurrentUser>(ME);
        expect(me.body).toMatchObject({ email: owner.email, role: 'OWNER', organisation: { status: 'PENDING' } });
        expect((await visitor.get('/api/v1/auth/sessions')).status).toBe(200);
        expect((await visitor.get('/api/v1/auth/security-log')).status).toBe(200);
        const tenantRoute = await visitor.get<ApiError>('/api/v1/notifications/unread-count');
        expect(tenantRoute.status).toBe(403);
        expect(tenantRoute.body.error).toBe('ORGANISATION_NOT_ACTIVE');
    });

    test('a platform admin signs in but is refused every company route', async ({ httpAs }) => {
        const platformAdmin = await httpAs(ACCOUNTS.platformAdmin);
        expect(okBody(await platformAdmin.get<CurrentUser>(ME)).role).toBe('PLATFORM_ADMIN');
        const tenantRoute = await platformAdmin.get<ApiError>('/api/v1/notifications');
        expect(tenantRoute.status).toBe(403);
        expect(tenantRoute.body.error).toBe('FORBIDDEN');
    });
});

test.describe('Sign-out', () => {
    test('ends the session, clears the cookies and is logged', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const observer = await httpAs(employee);
        const before = okBody(await employee.client.get<{ current: { id: string } }>('/api/v1/auth/sessions'));

        const logout = await employee.client.post('/api/v1/auth/logout');
        expect(logout.status).toBe(200);
        expect(setCookie(logout.headers, SESSION_COOKIE)).toMatch(/Expires=Thu, 01 Jan 1970/);
        expect(setCookie(logout.headers, XSRF_COOKIE)).toMatch(/Expires=Thu, 01 Jan 1970/);
        const after = await employee.client.get<ApiError>(ME);
        expect(after.status).toBe(401);
        expect(after.body.error).toBe('UNAUTHORIZED');
        expect((await employee.client.post<ApiError>('/api/v1/auth/logout')).status).toBe(401);

        const sessions = okBody(await observer.get<{ others: { content: { id: string }[] } }>('/api/v1/auth/sessions'));
        expect(sessions.others.content.map((session) => session.id)).not.toContain(before.current.id);
        const log = okBody(await observer.get<{ content: SecurityEvent[] }>('/api/v1/auth/security-log'));
        expect(log.content.map((event) => event.action)).toContain('auth.signed_out');
    });

    test('a cookie of an ended session answers SESSION_EXPIRED and is cleared', async ({ visitor, httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const login = await visitor.post(LOGIN, { email: employee.email, password: employee.password });
        const token = cookieValue(setCookie(login.headers, SESSION_COOKIE));
        expect((await visitor.post('/api/v1/auth/logout')).status).toBe(200);

        const stale = await visitor.get<ApiError>(ME, { headers: { Cookie: `${SESSION_COOKIE}=${token}` } });
        expect(stale.status).toBe(401);
        expect(stale.body.error).toBe('SESSION_EXPIRED');
        expect(setCookie(stale.headers, SESSION_COOKIE)).toMatch(/Expires=Thu, 01 Jan 1970/);
    });

    test('a visitor has no account to read', async ({ visitor }) => {
        const me = await visitor.get<ApiError>(ME);
        expect(me.status).toBe(401);
        expect(me.body).toMatchObject({ status: 401, error: 'UNAUTHORIZED', path: ME });
        expect(me.body.traceId).toBeTruthy();
    });
});

test.describe('Own name', () => {
    const PROFILE = '/api/v1/auth/profile';

    test('an admin renames themselves; the names are trimmed and shown everywhere', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const admin = await httpAs(await addAdministrator(owner));
        const renamed = await admin.put(PROFILE, { firstName: '  Jordan ', lastName: ' Okafor-Smith ' });
        expect(renamed.status).toBe(204);
        expect(okBody(await admin.get<CurrentUser>(ME))).toMatchObject({
            firstName: 'Jordan',
            lastName: 'Okafor-Smith',
        });
        expect((await admin.put(PROFILE, { firstName: 'Jordan', lastName: 'Okafor-Smith' })).status).toBe(204);

        const administrators = okBody(
            await owner.get<{ content: { firstName: string; lastName: string }[] }>(
                '/api/v1/organisation/administrators?search=Okafor-Smith',
            ),
        );
        expect(administrators.content).toEqual([expect.objectContaining({ firstName: 'Jordan' })]);
    });

    test('an owner renames themselves', async ({ playwright, httpAs }) => {
        resetRateLimits();
        const person = newPerson('owner.example');
        const companyName = newCompanyName();
        const company = await ApiSession.register(playwright.request, {
            companyName,
            owner: person,
            password: STRONG_PASSWORD,
        });
        await company.dispose();
        const platform = await ApiSession.signIn(playwright.request, ACCOUNTS.platformAdmin);
        await platform.approveCompany(companyName);
        await platform.dispose();

        const owner = await httpAs({ email: person.email, password: STRONG_PASSWORD });
        expect((await owner.put(PROFILE, { firstName: 'Avery', lastName: person.lastName })).status).toBe(204);
        expect(okBody(await owner.get<CurrentUser>(ME)).firstName).toBe('Avery');
    });

    test('an employee cannot rename themselves', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await hireEmployee(owner, httpAs);
        const refused = await employee.client.put<ApiError>(PROFILE, { firstName: 'Changed', lastName: 'Name' });
        expect(refused.status).toBe(403);
        expect(refused.body.error).toBe('FORBIDDEN');
        expect(okBody(await employee.client.get<CurrentUser>(ME)).firstName).toBe(employee.person.firstName);
    });

    test('names are required and bounded, each failure naming its field', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const admin = await httpAs(await addAdministrator(owner));
        const blank = await admin.put<ApiError>(PROFILE, { firstName: '   ', lastName: 'Valid' });
        expect(blank.status).toBe(400);
        expect(blank.body.error).toBe('VALIDATION_FAILED');
        expect(blank.body.details?.map((detail) => detail.field)).toEqual(['firstName']);

        const tooLong = await admin.put<ApiError>(PROFILE, { firstName: 'Valid', lastName: 'x'.repeat(101) });
        expect(tooLong.status).toBe(400);
        expect(tooLong.body.details?.map((detail) => detail.field)).toEqual(['lastName']);

        const missing = await admin.put<ApiError>(PROFILE, {});
        expect(missing.body.details?.map((detail) => detail.field).sort()).toEqual(['firstName', 'lastName']);
        expect(okBody(await admin.get<CurrentUser>(ME)).firstName).toBe('Robin');
    });
});
