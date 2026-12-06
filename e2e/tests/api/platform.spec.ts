import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import {
    addAdministrator,
    codeOf,
    COMPANY_DOMAIN,
    expect,
    fieldsOf,
    hireEmployee,
    test,
} from '../../support/company-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { type HttpClient } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';

interface Company {
    id: string;
    name: string;
    status: 'PENDING' | 'ACTIVE' | 'REJECTED';
    createdAt: string;
    decidedAt: string | null;
    decidedBy: { firstName: string; lastName: string } | null;
    rejectionReason: string | null;
    owners: { id: string; firstName: string; lastName: string; email: string }[];
    adminCount: number;
    activeEmployeeCount: number;
}

interface CompanyUser {
    email: string;
    role: string;
    status: string;
}

interface Page<T> {
    content: T[];
    totalElements: number;
}

type Counts = Record<Company['status'], number>;

const COMPANIES = '/api/v1/platform/organisations';
const PLATFORM_ORGANISATION_ID = '01960000-0000-7000-8000-000000000000';
const MINUTE_MS = 60_000;
const REASON = 'We could not verify this company.';

const search = async (platform: HttpClient, status: string, name: string): Promise<Page<Company>> => {
    const query = new URLSearchParams({ status, search: name });
    return (await platform.get<Page<Company>>(`${COMPANIES}?${query}`)).body;
};

test.describe('Platform administration of companies', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('a new company is listed as waiting with its owner and counted', async ({ platform, newCompany }) => {
        const before = (await platform.get<Counts>(`${COMPANIES}/counts`)).body;
        const company = await newCompany();
        const counts = await platform.get<Counts>(`${COMPANIES}/counts`);
        expect(counts.status).toBe(200);
        expect(counts.body).toEqual({ ...before, PENDING: before.PENDING + 1 });

        const page = await platform.get<Page<Company>>(`${COMPANIES}?search=${encodeURIComponent(company.name)}`);
        expect(page.status).toBe(200);
        expect(page.body.totalElements).toBe(1);
        const listed = page.body.content[0];
        expect(listed).toMatchObject({
            id: company.id,
            name: company.name,
            status: 'PENDING',
            decidedAt: null,
            decidedBy: null,
            rejectionReason: null,
            adminCount: 0,
            activeEmployeeCount: 0,
        });
        expect(Date.parse(listed?.createdAt ?? '')).toBeGreaterThan(Date.now() - MINUTE_MS);
        expect(listed?.owners.map(({ firstName, lastName, email }) => ({ firstName, lastName, email }))).toEqual([
            { firstName: company.owner.firstName, lastName: company.owner.lastName, email: company.owner.email },
        ]);
        expect((await search(platform, 'ACTIVE', company.name)).totalElements).toBe(0);
    });

    test('lists filter by status and never show the platform itself', async ({ platform }) => {
        const active = await platform.get<Page<Company>>(`${COMPANIES}?status=ACTIVE&size=100`);
        expect(active.status).toBe(200);
        const names = active.body.content.map((company) => company.name);
        expect(names).toEqual(expect.arrayContaining(['OSDB', 'Vortex']));
        expect(names).not.toContain('Workus Platform');
        expect(active.body.content.every((company) => company.status === 'ACTIVE')).toBe(true);

        const pending = await search(platform, 'PENDING', 'Lumen Studio');
        expect(pending.content.map((company) => company.name)).toEqual(['Lumen Studio']);

        const invalid = await platform.get(`${COMPANIES}?status=SUSPENDED`);
        expect(invalid.status).toBe(400);
        expect(fieldsOf(invalid)).toEqual(['status']);

        const platformItself = await platform.get(`${COMPANIES}/${PLATFORM_ORGANISATION_ID}`);
        expect(platformItself.status).toBe(404);
    });

    test('one company and its people: directory facts only', async ({ platform, newActiveCompany }) => {
        const company = await newActiveCompany();
        const admin = newPerson(COMPANY_DOMAIN);
        const employee = newPerson(COMPANY_DOMAIN);
        await addAdministrator(company.client, admin);
        expect((await hireEmployee(company.client, employee)).status).toBe(200);

        const found = await platform.get<Company>(`${COMPANIES}/${company.id}`);
        expect(found.status).toBe(200);
        expect(found.body).toMatchObject({ id: company.id, status: 'ACTIVE', adminCount: 1, activeEmployeeCount: 1 });

        const people = await platform.get<Page<CompanyUser>>(`${COMPANIES}/${company.id}/users`);
        expect(people.status).toBe(200);
        expect(people.body.totalElements).toBe(3);
        expect(people.body.content.map(({ email, role, status }) => ({ email, role, status }))).toEqual(
            expect.arrayContaining([
                { email: company.owner.email, role: 'OWNER', status: 'ACTIVE' },
                { email: admin.email, role: 'ADMIN', status: 'ACTIVE' },
                { email: employee.email, role: 'EMPLOYEE', status: 'ACTIVE' },
            ]),
        );
        expect(Object.keys(people.body.content[0] ?? {}).sort()).toEqual([
            'createdAt',
            'email',
            'firstName',
            'id',
            'lastName',
            'role',
            'status',
        ]);

        for (const role of ['OWNER', 'ADMIN', 'EMPLOYEE']) {
            const filtered = await platform.get<Page<CompanyUser>>(`${COMPANIES}/${company.id}/users?people=${role}`);
            expect(
                filtered.body.content.map((user) => user.role),
                role,
            ).toEqual([role]);
        }
        const searched = await platform.get<Page<CompanyUser>>(
            `${COMPANIES}/${company.id}/users?search=${encodeURIComponent(employee.lastName)}`,
        );
        expect(searched.body.content.map((user) => user.email)).toEqual([employee.email]);
    });

    test('unknown and malformed company ids', async ({ platform }) => {
        const unknown = randomUUID();
        for (const path of [`${COMPANIES}/${unknown}`, `${COMPANIES}/${unknown}/users`]) {
            const result = await platform.get(path);
            expect(result.status, path).toBe(404);
            expect(codeOf(result)).toBe('RESOURCE_NOT_FOUND');
        }
        const approval = await platform.post(`${COMPANIES}/${unknown}/approval`);
        expect(approval.status).toBe(404);
        const malformed = await platform.get(`${COMPANIES}/not-a-uuid`);
        expect(malformed.status).toBe(400);
        expect(codeOf(malformed)).toBe('INVALID_PARAMETER');
    });

    test('approving lets the company in; approving again changes nothing', async ({ platform, newCompany }) => {
        const company = await newCompany();
        const before = (await platform.get<Counts>(`${COMPANIES}/counts`)).body;

        const approved = await platform.post<Company>(`${COMPANIES}/${company.id}/approval`);
        expect(approved.status).toBe(200);
        expect(Date.parse(approved.body.decidedAt ?? '')).toBeGreaterThan(Date.now() - MINUTE_MS);
        expect(approved.body).toMatchObject({
            status: 'ACTIVE',
            decidedBy: { firstName: 'Alex', lastName: 'Morgan' },
            rejectionReason: null,
        });
        expect((await platform.get<Counts>(`${COMPANIES}/counts`)).body).toEqual({
            ...before,
            PENDING: before.PENDING - 1,
            ACTIVE: before.ACTIVE + 1,
        });

        await test.step('the owner works in the company with the same session', async () => {
            const organisation = await company.client.get<{ id: string }>('/api/v1/organisation');
            expect(organisation.status).toBe(200);
            expect(organisation.body.id).toBe(company.id);
        });

        await test.step('a repeat is a no-op', async () => {
            const again = await platform.post<Company>(`${COMPANIES}/${company.id}/approval`);
            expect(again.status).toBe(200);
            expect(again.body).toEqual(approved.body);
        });

        await test.step('an active company cannot be rejected', async () => {
            const rejection = await platform.post(`${COMPANIES}/${company.id}/rejection`, { reason: REASON });
            expect(rejection.status).toBe(422);
            expect(codeOf(rejection)).toBe('BUSINESS_RULE_VIOLATION');
            expect((await platform.get<Company>(`${COMPANIES}/${company.id}`)).body.status).toBe('ACTIVE');
        });
    });

    test('rejecting needs a reason, keeps the company out and shows the owner why', async ({
        platform,
        newCompany,
    }) => {
        const company = await newCompany();

        for (const body of [{}, { reason: '   ' }, { reason: 'x'.repeat(501) }]) {
            const invalid = await platform.post(`${COMPANIES}/${company.id}/rejection`, body);
            expect(invalid.status, JSON.stringify(body).slice(0, 40)).toBe(400);
            expect(fieldsOf(invalid)).toEqual(['reason']);
        }

        const rejected = await platform.post<Company>(`${COMPANIES}/${company.id}/rejection`, {
            reason: `  ${REASON}  `,
        });
        expect(rejected.status).toBe(200);
        expect(rejected.body).toMatchObject({
            status: 'REJECTED',
            rejectionReason: REASON,
            decidedBy: { firstName: 'Alex', lastName: 'Morgan' },
        });
        expect((await search(platform, 'REJECTED', company.name)).totalElements).toBe(1);
        expect((await search(platform, 'PENDING', company.name)).totalElements).toBe(0);

        await test.step('the owner sees the reason and stays out of the company', async () => {
            const me = await company.client.get<{ organisation: { status: string; rejectionReason: string } }>(
                '/api/v1/auth/me',
            );
            expect(me.body.organisation).toMatchObject({ status: 'REJECTED', rejectionReason: REASON });
            const organisation = await company.client.get('/api/v1/organisation');
            expect(organisation.status).toBe(403);
            expect(codeOf(organisation)).toBe('ORGANISATION_NOT_ACTIVE');
        });

        await test.step('rejecting again keeps the first decision', async () => {
            const again = await platform.post<Company>(`${COMPANIES}/${company.id}/rejection`, {
                reason: 'Another reason',
            });
            expect(again.status).toBe(200);
            expect(again.body).toEqual(rejected.body);
        });

        await test.step('a rejected company can still be approved', async () => {
            const approved = await platform.post<Company>(`${COMPANIES}/${company.id}/approval`);
            expect(approved.body).toMatchObject({ status: 'ACTIVE', rejectionReason: null });
            expect((await company.client.get('/api/v1/organisation')).status).toBe(200);
        });
    });

    test('platform admins are refused on tenant routes', async ({ platform }) => {
        const me = await platform.get<{ role: string }>('/api/v1/auth/me');
        expect(me.body.role).toBe('PLATFORM_ADMIN');
        for (const path of ['/api/v1/organisation', '/api/v1/employees', '/api/v1/billing', '/api/v1/structure']) {
            const result = await platform.get(path);
            expect(result.status, path).toBe(403);
            expect(codeOf(result), path).toBe('FORBIDDEN');
        }
        const adding = await platform.post(
            '/api/v1/organisation/administrators',
            { firstName: 'Pat', lastName: 'Platform', email: newPerson(COMPANY_DOMAIN).email },
            { idempotencyKey: true },
        );
        expect(adding.status).toBe(403);
    });

    test('company people and visitors are refused on platform routes', async ({ httpAs, visitor, newCompany }) => {
        const waiting = await newCompany();
        const target = `${COMPANIES}/${waiting.id}`;
        const members = await Promise.all([
            httpAs(ACCOUNTS.osdbOwner),
            httpAs(ACCOUNTS.osdbAdmin),
            httpAs(ACCOUNTS.osdbEmployee),
        ]);
        for (const client of [...members, waiting.client]) {
            for (const path of [COMPANIES, `${COMPANIES}/counts`, target, `${target}/users`]) {
                const result = await client.get(path);
                expect(result.status, path).toBe(403);
                expect(codeOf(result)).toBe('FORBIDDEN');
            }
            expect((await client.post(`${target}/approval`)).status).toBe(403);
        }
        expect((await waiting.client.get<{ organisation: { status: string } }>('/api/v1/auth/me')).body).toMatchObject({
            organisation: { status: 'PENDING' },
        });

        for (const path of [COMPANIES, `${COMPANIES}/counts`, target]) {
            const result = await visitor.get(path);
            expect(result.status, path).toBe(401);
        }
        expect((await visitor.post(`${target}/approval`)).status).toBe(401);
    });
});
