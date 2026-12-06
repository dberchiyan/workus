import { ACCOUNTS } from '../../support/accounts.ts';
import {
    codeOf,
    COMPANY_DOMAIN,
    expect,
    fieldsOf,
    type OrganisationBody,
    registrationOf,
    test,
} from '../../support/company-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { newCompanyName, newPerson, STRONG_PASSWORD } from '../../support/people.ts';

interface CurrentUser {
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
}

const REGISTRATIONS = '/api/v1/registrations';
const TENANT_ROUTES = [
    '/api/v1/organisation',
    '/api/v1/employees',
    '/api/v1/billing',
    '/api/v1/structure',
    '/api/v1/dashboard/admin',
];

test.describe('Registration', () => {
    test.beforeEach(() => {
        resetRateLimits();
    });

    test('creates a waiting company and signs its owner in', async ({ visitor }) => {
        const companyName = newCompanyName();
        const owner = newPerson(COMPANY_DOMAIN);
        const result = await visitor.post<OrganisationBody>(REGISTRATIONS, {
            ...registrationOf(`  ${companyName}  `, owner),
            email: owner.email.toUpperCase(),
        });
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({ name: companyName, version: 0 });

        const me = await visitor.get<CurrentUser>('/api/v1/auth/me');
        expect(me.status).toBe(200);
        expect(me.body).toMatchObject({
            email: owner.email,
            firstName: owner.firstName,
            lastName: owner.lastName,
            role: 'OWNER',
            organisation: {
                id: result.body.id,
                name: companyName,
                status: 'PENDING',
                rejectionReason: null,
                billing: { plan: 'STARTER', features: [], maxEmployees: 10, graceEndsAt: null },
            },
        });
    });

    test('the owner can sign in again with the chosen password', async ({ visitor, httpAs }) => {
        const owner = newPerson(COMPANY_DOMAIN);
        expect((await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner))).status).toBe(200);
        const again = await httpAs({ email: owner.email, password: STRONG_PASSWORD });
        expect((await again.get<CurrentUser>('/api/v1/auth/me')).body.role).toBe('OWNER');
    });

    test('an empty body names every required field', async ({ visitor }) => {
        const result = await visitor.post(REGISTRATIONS, {});
        expect(result.status).toBe(400);
        expect(codeOf(result)).toBe('VALIDATION_FAILED');
        expect(fieldsOf(result).sort()).toEqual(['email', 'firstName', 'lastName', 'organisationName', 'password']);
    });

    test('blank, too long and malformed values are refused by field', async ({ visitor }) => {
        const owner = newPerson(COMPANY_DOMAIN);
        const cases: { patch: Record<string, string>; field: string }[] = [
            { patch: { organisationName: '   ' }, field: 'organisationName' },
            { patch: { organisationName: 'N'.repeat(101) }, field: 'organisationName' },
            { patch: { firstName: '' }, field: 'firstName' },
            { patch: { lastName: 'L'.repeat(101) }, field: 'lastName' },
            { patch: { email: 'not-an-email' }, field: 'email' },
            { patch: { email: `${'a'.repeat(250)}@x.io` }, field: 'email' },
        ];
        for (const { patch, field } of cases) {
            resetRateLimits();
            const result = await visitor.post(REGISTRATIONS, { ...registrationOf(newCompanyName(), owner), ...patch });
            expect(result.status, JSON.stringify(patch)).toBe(400);
            expect(fieldsOf(result), JSON.stringify(patch)).toEqual([field]);
        }
        resetRateLimits();
        expect((await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner))).status).toBe(200);
    });

    test('a password must follow every password rule', async ({ visitor }) => {
        const owner = newPerson(COMPANY_DOMAIN);
        const weak = [
            'Short-1a!',
            'lowercase-only-42!',
            'UPPERCASE-ONLY-42!',
            'No-Digits-Here-Ok!',
            'NoSymbols4242abc',
            `Aa1!${'x'.repeat(125)}`,
        ];
        for (const password of weak) {
            resetRateLimits();
            const result = await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner, password));
            expect(result.status, password).toBe(400);
            expect(fieldsOf(result), password).toEqual(['password']);
        }

        await test.step('nothing was created: the same email still registers', async () => {
            resetRateLimits();
            expect((await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner))).status).toBe(200);
        });
    });

    test('an email that has an account anywhere is refused on the email field', async ({ visitor }) => {
        for (const email of [ACCOUNTS.osdbOwner.email, ACCOUNTS.vortexOwner.email.toUpperCase()]) {
            const owner = { ...newPerson(COMPANY_DOMAIN), email };
            const result = await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner));
            expect(result.status, email).toBe(409);
            expect(codeOf(result)).toBe('CONFLICT');
            expect(fieldsOf(result)).toEqual(['email']);
        }
        const me = await visitor.get('/api/v1/auth/me');
        expect(me.status).toBe(401);
    });

    test('a repeated registration is refused on the taken email and creates nothing twice', async ({
        visitor,
        platform,
    }) => {
        const companyName = newCompanyName();
        const body = registrationOf(companyName, newPerson(COMPANY_DOMAIN));
        expect((await visitor.post(REGISTRATIONS, body)).status).toBe(200);
        const repeat = await visitor.post(REGISTRATIONS, body);
        expect(repeat.status).toBe(409);
        expect(codeOf(repeat)).toBe('CONFLICT');

        const query = new URLSearchParams({ status: 'PENDING', search: companyName });
        const list = await platform.get<{ totalElements: number }>(`/api/v1/platform/organisations?${query}`);
        expect(list.body.totalElements).toBe(1);
    });

    test('a fourth sign-up from one network within the hour is rate limited', async ({ visitor }) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const result = await visitor.post(
                REGISTRATIONS,
                registrationOf(newCompanyName(), newPerson(COMPANY_DOMAIN)),
            );
            expect(result.status).toBe(200);
        }
        const owner = newPerson(COMPANY_DOMAIN);
        const limited = await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner));
        expect(limited.status).toBe(429);
        expect(codeOf(limited)).toBe('RATE_LIMIT_EXCEEDED');

        await test.step('the refused sign-up created no account', async () => {
            resetRateLimits();
            expect((await visitor.post(REGISTRATIONS, registrationOf(newCompanyName(), owner))).status).toBe(200);
        });
    });

    test('a waiting company is closed to tenant routes, while the account routes stay open', async ({ newCompany }) => {
        const { client } = await newCompany();
        for (const path of TENANT_ROUTES) {
            const result = await client.get(path);
            expect(result.status, path).toBe(403);
            expect(codeOf(result), path).toBe('ORGANISATION_NOT_ACTIVE');
        }
        const rename = await client.put('/api/v1/organisation', { name: newCompanyName(), version: 0 });
        expect(rename.status).toBe(403);
        expect(codeOf(rename)).toBe('ORGANISATION_NOT_ACTIVE');

        expect((await client.get('/api/v1/auth/me')).status).toBe(200);
        expect((await client.get('/api/v1/auth/sessions')).status).toBe(200);
        expect((await client.get('/api/v1/auth/security-log')).status).toBe(200);
        expect((await client.post('/api/v1/auth/logout')).status).toBe(200);
        expect((await client.get('/api/v1/auth/me')).status).toBe(401);
    });

    test('an approved company starts on Starter with a default structure', async ({ newActiveCompany }) => {
        const { client } = await newActiveCompany();
        const me = await client.get<CurrentUser>('/api/v1/auth/me');
        expect(me.body.organisation.status).toBe('ACTIVE');
        const structure = await client.get<{ departments: { positions: unknown[] }[] }>('/api/v1/structure');
        expect(structure.status).toBe(200);
        expect(structure.body.departments.length).toBeGreaterThan(0);
        const positions = await client.get<{ content: unknown[] }>('/api/v1/positions');
        expect(positions.body.content.length).toBeGreaterThan(0);
    });
});
