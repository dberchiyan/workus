import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import {
    addAdministrator,
    type AdministratorBody,
    codeOf,
    COMPANY_DOMAIN,
    expect,
    fieldsOf,
    hireEmployee,
    type OrganisationBody,
    test,
} from '../../support/company-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { type HttpClient } from '../../support/http.ts';
import { newCompanyName, newPerson } from '../../support/people.ts';

interface Page<T> {
    content: T[];
    totalElements: number;
}

const ORGANISATION = '/api/v1/organisation';
const ADMINISTRATORS = '/api/v1/organisation/administrators';
const TEMPORARY_PASSWORD_LENGTH = 16;

const roleOf = (userId: string): string => `${ADMINISTRATORS}/${userId}/role`;

const administratorsOf = async (client: HttpClient): Promise<AdministratorBody[]> =>
    (await client.get<Page<AdministratorBody>>(`${ADMINISTRATORS}?size=100`)).body.content;

test.describe('Organisation', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('every member reads their own organisation; a visitor is refused', async ({ httpAs, visitor }) => {
        for (const account of [ACCOUNTS.osdbOwner, ACCOUNTS.osdbAdmin, ACCOUNTS.osdbEmployee]) {
            const result = await (await httpAs(account)).get<OrganisationBody>(ORGANISATION);
            expect(result.status, account.email).toBe(200);
            expect(result.body.name).toBe('OSDB');
        }
        const vortex = await (await httpAs(ACCOUNTS.vortexOwner)).get<OrganisationBody>(ORGANISATION);
        expect(vortex.body.name).toBe('Vortex');
        expect((await visitor.get(ORGANISATION)).status).toBe(401);
    });

    test('the owner renames the company; a save without a change keeps the version', async ({
        platform,
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const before = (await company.client.get<OrganisationBody>(ORGANISATION)).body;
        const name = newCompanyName();

        const renamed = await company.client.put<OrganisationBody>(ORGANISATION, {
            name: `  ${name}  `,
            version: before.version,
        });
        expect(renamed.status).toBe(200);
        expect(renamed.body).toEqual({ id: company.id, name, version: before.version + 1 });
        expect((await company.client.get<OrganisationBody>(ORGANISATION)).body).toEqual(renamed.body);
        const me = await company.client.get<{ organisation: { name: string } }>('/api/v1/auth/me');
        expect(me.body.organisation.name).toBe(name);
        const listed = await platform.get<{ name: string }>(`/api/v1/platform/organisations/${company.id}`);
        expect(listed.body.name).toBe(name);

        await test.step('the same name writes nothing', async () => {
            const same = await company.client.put<OrganisationBody>(ORGANISATION, {
                name,
                version: renamed.body.version,
            });
            expect(same.status).toBe(200);
            expect(same.body).toEqual(renamed.body);
        });

        await test.step('a stale version is refused', async () => {
            const stale = await company.client.put(ORGANISATION, { name: newCompanyName(), version: before.version });
            expect(stale.status).toBe(409);
            expect(codeOf(stale)).toBe('CONCURRENT_MODIFICATION');
            expect((await company.client.get<OrganisationBody>(ORGANISATION)).body.name).toBe(name);
        });

        await test.step('blank, too long and missing values name their field', async () => {
            const cases: { body: Record<string, unknown>; field: string }[] = [
                { body: { name: '  ', version: renamed.body.version }, field: 'name' },
                { body: { name: 'N'.repeat(101), version: renamed.body.version }, field: 'name' },
                { body: { name }, field: 'version' },
            ];
            for (const { body, field } of cases) {
                const invalid = await company.client.put(ORGANISATION, body);
                expect(invalid.status, field).toBe(400);
                expect(fieldsOf(invalid)).toEqual([field]);
            }
        });
    });

    test('admins and employees cannot rename the company', async ({ httpAs, newActiveCompany }) => {
        const company = await newActiveCompany();
        const adminPerson = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, adminPerson);
        const employeePerson = newPerson(COMPANY_DOMAIN);
        const hired = await hireEmployee(company.client, employeePerson);
        const clients = await Promise.all([
            httpAs({ email: adminPerson.email, password: admin.temporaryPassword }),
            httpAs({ email: employeePerson.email, password: hired.body.temporaryPassword ?? '' }),
        ]);
        for (const client of clients) {
            const result = await client.put(ORGANISATION, { name: newCompanyName(), version: 0 });
            expect(result.status).toBe(403);
            expect(codeOf(result)).toBe('FORBIDDEN');
        }
        expect((await company.client.get<OrganisationBody>(ORGANISATION)).body.name).toBe(company.name);
    });

    test('the administrators list holds owners and admins of the company only', async ({
        httpAs,
        visitor,
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const adminPerson = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, adminPerson);
        const employeePerson = newPerson(COMPANY_DOMAIN);
        const hired = await hireEmployee(company.client, employeePerson);

        const asAdmin = await httpAs({ email: adminPerson.email, password: admin.temporaryPassword });
        const list = await asAdmin.get<Page<AdministratorBody>>(ADMINISTRATORS);
        expect(list.status).toBe(200);
        expect(list.body.totalElements).toBe(2);
        expect(
            list.body.content.map(({ email, role }) => ({ email, role })).sort((a, b) => a.role.localeCompare(b.role)),
        ).toEqual([
            { email: adminPerson.email, role: 'ADMIN' },
            { email: company.owner.email, role: 'OWNER' },
        ]);

        const searched = await asAdmin.get<Page<AdministratorBody>>(
            `${ADMINISTRATORS}?search=${encodeURIComponent(adminPerson.lastName)}`,
        );
        expect(searched.body.content.map((person) => person.email)).toEqual([adminPerson.email]);

        const osdb = await administratorsOf(await httpAs(ACCOUNTS.osdbOwner));
        expect(osdb.map((person) => person.email)).not.toContain(adminPerson.email);

        const employee = await httpAs({ email: employeePerson.email, password: hired.body.temporaryPassword ?? '' });
        const refused = await employee.get(ADMINISTRATORS);
        expect(refused.status).toBe(403);
        expect(codeOf(refused)).toBe('FORBIDDEN');
        expect((await visitor.get(ADMINISTRATORS)).status).toBe(401);
    });

    test('an owner adds an admin with a one-time password; the role is always ADMIN', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const person = newPerson(COMPANY_DOMAIN);
        const key = randomUUID();
        const body = { firstName: person.firstName, lastName: person.lastName, email: person.email, role: 'OWNER' };

        const added = await company.client.post<AdministratorBody & { temporaryPassword: string | null }>(
            ADMINISTRATORS,
            body,
            { idempotencyKey: key },
        );
        expect(added.status).toBe(200);
        expect(added.body).toMatchObject({
            firstName: person.firstName,
            lastName: person.lastName,
            email: person.email,
            role: 'ADMIN',
        });
        const password = added.body.temporaryPassword ?? '';
        expect(password).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
        expect(password).toMatch(/\p{Lu}/u);
        expect(password).toMatch(/\p{Ll}/u);
        expect(password).toMatch(/\p{Nd}/u);
        expect(password).toMatch(/[^\p{L}\p{Nd}\s]/u);

        await test.step('the new admin signs in with it', async () => {
            const admin = await httpAs({ email: person.email, password });
            const me = await admin.get<{ role: string; organisation: { id: string } }>('/api/v1/auth/me');
            expect(me.body).toMatchObject({ role: 'ADMIN', organisation: { id: company.id } });
            expect((await admin.get('/api/v1/billing')).status).toBe(403);
        });

        await test.step('a retry with the same key replays the answer without the password', async () => {
            const replay = await company.client.post<AdministratorBody & { temporaryPassword: string | null }>(
                ADMINISTRATORS,
                body,
                { idempotencyKey: key },
            );
            expect(replay.status).toBe(200);
            expect(replay.body).toEqual({ ...added.body, temporaryPassword: null });
            const admins = await administratorsOf(company.client);
            expect(admins.filter((admin) => admin.email === person.email)).toHaveLength(1);
        });

        await test.step('the same key with another body is refused', async () => {
            const reused = await company.client.post(
                ADMINISTRATORS,
                { ...body, firstName: 'Other' },
                { idempotencyKey: key },
            );
            expect(reused.status).toBe(409);
            expect(codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');
        });
    });

    test('adding an admin is refused without a key, with a taken email or invalid fields', async ({
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const person = newPerson(COMPANY_DOMAIN);
        const body = { firstName: person.firstName, lastName: person.lastName, email: person.email };

        const withoutKey = await company.client.post(ADMINISTRATORS, body);
        expect(withoutKey.status).toBe(400);
        expect(codeOf(withoutKey)).toBe('INVALID_PARAMETER');

        for (const email of [ACCOUNTS.osdbEmployee.email, ACCOUNTS.vortexOwner.email.toUpperCase()]) {
            const taken = await company.client.post(ADMINISTRATORS, { ...body, email }, { idempotencyKey: true });
            expect(taken.status, email).toBe(409);
            expect(codeOf(taken)).toBe('CONFLICT');
            expect(fieldsOf(taken)).toEqual(['email']);
        }

        const empty = await company.client.post(ADMINISTRATORS, {}, { idempotencyKey: true });
        expect(empty.status).toBe(400);
        expect(fieldsOf(empty).sort()).toEqual(['email', 'firstName', 'lastName']);
        const malformed = await company.client.post(
            ADMINISTRATORS,
            { ...body, email: 'nobody', lastName: 'L'.repeat(101) },
            { idempotencyKey: true },
        );
        expect(fieldsOf(malformed).sort()).toEqual(['email', 'lastName']);

        expect(await administratorsOf(company.client)).toHaveLength(1);
    });

    test('only owners add admins', async ({ httpAs, newActiveCompany }) => {
        const company = await newActiveCompany();
        const adminPerson = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, adminPerson);
        const asAdmin = await httpAs({ email: adminPerson.email, password: admin.temporaryPassword });
        const person = newPerson(COMPANY_DOMAIN);
        const refused = await asAdmin.post(
            ADMINISTRATORS,
            { firstName: person.firstName, lastName: person.lastName, email: person.email },
            { idempotencyKey: true },
        );
        expect(refused.status).toBe(403);
        expect(codeOf(refused)).toBe('FORBIDDEN');
        expect((await administratorsOf(company.client)).map((one) => one.email)).not.toContain(person.email);
    });
});

test.describe('Administrator roles', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('promoting an admin ends their sessions and gives them owner rights', async ({ httpAs, newActiveCompany }) => {
        const company = await newActiveCompany();
        const person = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, person);
        const account = { email: person.email, password: admin.temporaryPassword };
        const adminSession = await httpAs(account);
        expect((await adminSession.get('/api/v1/billing')).status).toBe(403);

        const promoted = await company.client.put<AdministratorBody>(roleOf(admin.id), {
            role: 'OWNER',
            version: admin.version,
        });
        expect(promoted.status).toBe(200);
        expect(promoted.body).toMatchObject({ id: admin.id, role: 'OWNER', version: admin.version + 1 });

        expect((await adminSession.get('/api/v1/auth/me')).status).toBe(401);
        const again = await httpAs(account);
        expect((await again.get<{ role: string }>('/api/v1/auth/me')).body.role).toBe('OWNER');
        expect((await again.get('/api/v1/billing')).status).toBe(200);
        expect((await company.client.get('/api/v1/auth/me')).status).toBe(200);
    });

    test('a stale version is refused and changes nothing', async ({ newActiveCompany }) => {
        const company = await newActiveCompany();
        const admin = await addAdministrator(company.client, newPerson(COMPANY_DOMAIN));
        const stale = await company.client.put(roleOf(admin.id), { role: 'OWNER', version: admin.version + 1 });
        expect(stale.status).toBe(409);
        expect(codeOf(stale)).toBe('CONCURRENT_MODIFICATION');
        const listed = (await administratorsOf(company.client)).find((one) => one.id === admin.id);
        expect(listed).toMatchObject({ role: 'ADMIN', version: admin.version });
    });

    test('the last owner cannot step down; with a second owner they can and keep their session', async ({
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const me = await company.client.get<{ id: string }>('/api/v1/auth/me');
        const ownerId = me.body.id;
        const ownerVersion = (await administratorsOf(company.client)).find((one) => one.id === ownerId)?.version ?? 0;

        const lastOwner = await company.client.put(roleOf(ownerId), { role: 'ADMIN', version: ownerVersion });
        expect(lastOwner.status).toBe(422);
        expect(codeOf(lastOwner)).toBe('BUSINESS_RULE_VIOLATION');

        const admin = await addAdministrator(company.client, newPerson(COMPANY_DOMAIN));
        const promoted = await company.client.put<AdministratorBody>(roleOf(admin.id), {
            role: 'OWNER',
            version: admin.version,
        });
        expect(promoted.status).toBe(200);

        const steppedDown = await company.client.put<AdministratorBody>(roleOf(ownerId), {
            role: 'ADMIN',
            version: ownerVersion,
        });
        expect(steppedDown.status).toBe(200);
        expect(steppedDown.body.role).toBe('ADMIN');

        await test.step('the session they acted from stays, with admin rights', async () => {
            const after = await company.client.get<{ role: string }>('/api/v1/auth/me');
            expect(after.status).toBe(200);
            expect(after.body.role).toBe('ADMIN');
            expect((await company.client.get(ADMINISTRATORS)).status).toBe(200);
            const billing = await company.client.get('/api/v1/billing');
            expect(billing.status).toBe(403);
            const roles = await company.client.put(roleOf(admin.id), { role: 'ADMIN', version: 0 });
            expect(roles.status).toBe(403);
        });
    });

    test('the same role again is a no-op', async ({ newActiveCompany }) => {
        const company = await newActiveCompany();
        const admin = await addAdministrator(company.client, newPerson(COMPANY_DOMAIN));
        const same = await company.client.put<AdministratorBody>(roleOf(admin.id), {
            role: 'ADMIN',
            version: admin.version,
        });
        expect(same.status).toBe(200);
        expect(same.body).toMatchObject({ role: 'ADMIN', version: admin.version });
    });

    test('roles change only between owner and admin, by owners, within the company', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        const adminPerson = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, adminPerson);
        const employeePerson = newPerson(COMPANY_DOMAIN);
        const hired = (await hireEmployee(company.client, employeePerson)).body;
        const osdbAdminId = (await (await httpAs(ACCOUNTS.osdbAdmin)).get<{ id: string }>('/api/v1/auth/me')).body.id;

        await test.step('an invalid role or a missing version names the field', async () => {
            const invalid = await company.client.put(roleOf(admin.id), { role: 'EMPLOYEE', version: admin.version });
            expect(invalid.status).toBe(400);
            expect(fieldsOf(invalid)).toEqual(['role']);
            const noVersion = await company.client.put(roleOf(admin.id), { role: 'OWNER' });
            expect(fieldsOf(noVersion)).toEqual(['version']);
            const malformed = await company.client.put(roleOf('nobody'), { role: 'OWNER', version: 0 });
            expect(malformed.status).toBe(400);
            expect(codeOf(malformed)).toBe('INVALID_PARAMETER');
        });

        await test.step("another company's user and an unknown id answer like missing ones", async () => {
            for (const userId of [osdbAdminId, randomUUID()]) {
                const result = await company.client.put(roleOf(userId), { role: 'OWNER', version: 0 });
                expect(result.status).toBe(404);
                expect(codeOf(result)).toBe('RESOURCE_NOT_FOUND');
            }
            const osdb = await administratorsOf(await httpAs(ACCOUNTS.osdbOwner));
            expect(osdb.find((one) => one.id === osdbAdminId)?.role).toBe('ADMIN');
        });

        await test.step('an employee of the company is not an administrator', async () => {
            const employee = await httpAs({ email: employeePerson.email, password: hired.temporaryPassword ?? '' });
            const employeeId = (await employee.get<{ id: string }>('/api/v1/auth/me')).body.id;
            const result = await company.client.put(roleOf(employeeId), { role: 'OWNER', version: 0 });
            expect(result.status).toBe(422);
            expect(codeOf(result)).toBe('BUSINESS_RULE_VIOLATION');
            expect((await employee.get<{ role: string }>('/api/v1/auth/me')).body.role).toBe('EMPLOYEE');
        });

        await test.step('an admin cannot change roles', async () => {
            const asAdmin = await httpAs({ email: adminPerson.email, password: admin.temporaryPassword });
            const result = await asAdmin.put(roleOf(admin.id), { role: 'OWNER', version: admin.version });
            expect(result.status).toBe(403);
            expect(codeOf(result)).toBe('FORBIDDEN');
        });
    });
});
