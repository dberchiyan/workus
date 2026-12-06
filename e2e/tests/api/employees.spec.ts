import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import {
    type EmployeeListItem,
    expectRefused,
    groupMember,
    hire,
    listEmployees,
    me,
    newTag,
    type Page,
    type PositionOption,
    positionsOf,
    profileOf,
    type Responsible,
} from '../../support/employee-helpers.ts';
import { expect, test } from '../../support/fixtures.ts';

interface Summary {
    totalActive: number;
    newLast30Days: number;
    terminatedLast90Days: number;
    averageTenureDays: number;
    withoutResponsible: number;
}

interface CategoryCounts {
    total: number;
    categories: { id: string; name: string; employeeCount: number }[];
}

const UNKNOWN_ID = '01960000-0000-7000-8000-00000000abcd';
const DAY_MS = 86_400_000;

const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;

const namesOf = (page: Page<EmployeeListItem>): string[] => page.content.map((employee) => employee.firstName);

/** Two positions of different departments, so the department filter has something to tell apart. */
const positionsInTwoDepartments = (positions: PositionOption[]): [PositionOption, PositionOption] => {
    const [first] = positions;
    const second = positions.find((position) => position.category.id !== first?.category.id);
    if (!first || !second) {
        throw new Error('The seed has fewer than two departments with positions');
    }
    return [first, second];
};

test.describe('Employees API', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the list pages and sorts by name and start date', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const today = todayIso();
        await hire(admin, groupMember(tag, 'Cyrus'), { startsAt: addDays(today, -20) });
        await hire(admin, groupMember(tag, 'Aaron'), { startsAt: addDays(today, -30) });
        await hire(admin, groupMember(tag, 'Bella'), { startsAt: addDays(today, -10) });

        const byName = await listEmployees(admin, `?search=${tag}`);
        expect(byName.totalElements).toBe(3);
        expect(namesOf(byName)).toEqual(['Aaron', 'Bella', 'Cyrus']);
        expect(namesOf(await listEmployees(admin, `?search=${tag}&sort=name,desc`))).toEqual([
            'Cyrus',
            'Bella',
            'Aaron',
        ]);
        expect(namesOf(await listEmployees(admin, `?search=${tag}&sort=startsAt,asc`))).toEqual([
            'Aaron',
            'Cyrus',
            'Bella',
        ]);
        expect(namesOf(await listEmployees(admin, `?search=${tag}&sort=startsAt,desc`))).toEqual([
            'Bella',
            'Cyrus',
            'Aaron',
        ]);

        const firstPage = await listEmployees(admin, `?search=${tag}&size=2&page=0`);
        const secondPage = await listEmployees(admin, `?search=${tag}&size=2&page=1`);
        const pastTheEnd = await listEmployees(admin, `?search=${tag}&size=2&page=5`);
        expect(namesOf(firstPage)).toEqual(['Aaron', 'Bella']);
        expect(namesOf(secondPage)).toEqual(['Cyrus']);
        expect(pastTheEnd.content).toEqual([]);
        expect([firstPage.totalElements, secondPage.totalElements, pastTheEnd.totalElements]).toEqual([3, 3, 3]);
    });

    test('a list item carries the position, responsibles and status', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminUser = await me(admin);
        const person = groupMember(newTag(), 'Dana');
        const startsAt = addDays(todayIso(), -3);
        const { id } = await hire(admin, person, { startsAt, responsibleUserIds: [adminUser.id] });

        const page = await listEmployees(admin, `?search=${encodeURIComponent(person.email)}`);
        expect(page.totalElements).toBe(1);
        expect(page.content[0]).toMatchObject({
            id,
            firstName: 'Dana',
            lastName: person.lastName,
            email: person.email,
            startsAt,
            terminatedAt: null,
            status: 'ACTIVE',
            responsibleCount: 1,
            responsibles: [{ id: adminUser.id, firstName: 'Marcus', lastName: 'Reid' }],
            position: { id: expect.any(String), title: expect.any(String), category: { id: expect.any(String) } },
        });
    });

    test('search matches first name, last name and email, any case, every word', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const elena = groupMember(tag, 'Elena');
        await hire(admin, elena);
        await hire(admin, groupMember(tag, 'Felix'));

        expect((await listEmployees(admin, `?search=${tag.toUpperCase()}`)).totalElements).toBe(2);
        expect(namesOf(await listEmployees(admin, `?search=${encodeURIComponent(`elena ${tag}`)}`))).toEqual(['Elena']);
        expect(namesOf(await listEmployees(admin, `?search=${encodeURIComponent(elena.email.toUpperCase())}`))).toEqual(
            ['Elena'],
        );
        expect(namesOf(await listEmployees(admin, `?search=${encodeURIComponent(`  ${tag}   felix `)}`))).toEqual([
            'Felix',
        ]);
        expect((await listEmployees(admin, `?search=${encodeURIComponent(`nobody ${tag}`)}`)).totalElements).toBe(0);
    });

    test('the status filter tells active people from those who left', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const today = todayIso();
        const stays = await hire(admin, groupMember(tag, 'Gina'), { startsAt: addDays(today, -40) });
        const left = await hire(admin, groupMember(tag, 'Hugo'), { startsAt: addDays(today, -40) });
        const leaving = await hire(admin, groupMember(tag, 'Iris'), { startsAt: addDays(today, -40) });
        for (const [employee, terminatedAt] of [
            [left, addDays(today, -1)],
            [leaving, addDays(today, 14)],
        ] as const) {
            const { version } = await profileOf(admin, employee.id);
            const result = await admin.put(`/api/v1/employees/${employee.id}/termination`, {
                terminatedAt,
                reason: 'RESIGNATION',
                version,
            });
            expect(result.status).toBe(204);
        }

        const active = await listEmployees(admin, `?search=${tag}`);
        expect(namesOf(active)).toEqual(['Gina', 'Iris']);
        expect(active.content.map((employee) => employee.status)).toEqual(['ACTIVE', 'ACTIVE']);
        expect(active.content[1]?.terminatedAt).toBe(addDays(today, 14));
        expect(active.content[0]?.id).toBe(stays.id);

        const terminated = await listEmployees(admin, `?search=${tag}&status=TERMINATED`);
        expect(terminated.content.map((employee) => [employee.id, employee.status, employee.terminatedAt])).toEqual([
            [left.id, 'TERMINATED', addDays(today, -1)],
        ]);
    });

    test('the department filter and the counts per department follow search and status', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const [first, second] = positionsInTwoDepartments(await positionsOf(admin));
        const tag = newTag();
        await hire(admin, groupMember(tag, 'Jonas'), { positionId: first.id });
        await hire(admin, groupMember(tag, 'Kira'), { positionId: first.id });
        await hire(admin, groupMember(tag, 'Lena'), { positionId: second.id });

        expect(namesOf(await listEmployees(admin, `?search=${tag}&categoryId=${first.category.id}`))).toEqual([
            'Jonas',
            'Kira',
        ]);
        expect(namesOf(await listEmployees(admin, `?search=${tag}&categoryId=${second.category.id}`))).toEqual([
            'Lena',
        ]);
        expect((await listEmployees(admin, `?search=${tag}&categoryId=${UNKNOWN_ID}`)).totalElements).toBe(0);

        const counts = await admin.get<CategoryCounts>(`/api/v1/position-categories?search=${tag}`);
        expect(counts.status).toBe(200);
        expect(counts.body.total).toBe(3);
        const countOf = (categoryId: string): number | undefined =>
            counts.body.categories.find((category) => category.id === categoryId)?.employeeCount;
        expect(countOf(first.category.id)).toBe(2);
        expect(countOf(second.category.id)).toBe(1);
        expect(counts.body.categories.reduce((sum, category) => sum + category.employeeCount, 0)).toBe(3);

        const terminated = await admin.get<CategoryCounts>(
            `/api/v1/position-categories?search=${tag}&status=TERMINATED`,
        );
        expect(terminated.body.total).toBe(0);
        expect(terminated.body.categories.every((category) => category.employeeCount === 0)).toBe(true);
    });

    test('list parameters out of range are refused, never clamped', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        expectRefused(await admin.get('/api/v1/employees?size=0'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get('/api/v1/employees?size=101'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get('/api/v1/employees?page=-1'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get('/api/v1/employees?sort=email,asc'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get('/api/v1/employees?sort=name,up'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get('/api/v1/employees?status=ON_LEAVE'), 400, 'VALIDATION_FAILED', 'status');
        expectRefused(await admin.get('/api/v1/employees?categoryId=sales'), 400, 'VALIDATION_FAILED', 'categoryId');
        expectRefused(
            await admin.get(`/api/v1/employees?search=${'a'.repeat(101)}`),
            400,
            'VALIDATION_FAILED',
            'search',
        );
        expect((await admin.get(`/api/v1/employees?size=100&search=${'a'.repeat(100)}`)).status).toBe(200);
    });

    test('the summary counts headcount, recent hires and leavers, tenure and people without a responsible', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminUser = await me(admin);
        const readSummary = async (): Promise<Summary> => {
            const result = await admin.get<Summary>('/api/v1/employees/summary');
            expect(result.status).toBe(200);
            return result.body;
        };
        const today = todayIso();
        const tag = newTag();
        const before = await readSummary();

        await hire(admin, groupMember(tag, 'Mona'));
        const withNewHire = await readSummary();
        expect(withNewHire).toMatchObject({
            totalActive: before.totalActive + 1,
            newLast30Days: before.newLast30Days + 1,
            terminatedLast90Days: before.terminatedLast90Days,
            withoutResponsible: before.withoutResponsible + 1,
        });

        const longAgo = addDays(today, -3650);
        await hire(admin, groupMember(tag, 'Nico'), { startsAt: longAgo, responsibleUserIds: [adminUser.id] });
        const withVeteran = await readSummary();
        expect(withVeteran).toMatchObject({
            totalActive: withNewHire.totalActive + 1,
            newLast30Days: withNewHire.newLast30Days,
            withoutResponsible: withNewHire.withoutResponsible,
        });
        const expectedTenure =
            (withNewHire.averageTenureDays * withNewHire.totalActive + daysBetween(longAgo, today)) /
            withVeteran.totalActive;
        expect(Math.abs(withVeteran.averageTenureDays - expectedTenure)).toBeLessThanOrEqual(1);

        await hire(admin, groupMember(tag, 'Omar'), { startsAt: addDays(today, -30) });
        expect((await readSummary()).newLast30Days).toBe(withVeteran.newLast30Days);

        const leaver = await hire(admin, groupMember(tag, 'Pia'), { startsAt: addDays(today, -100) });
        const beforeLeaving = await readSummary();
        const { version } = await profileOf(admin, leaver.id);
        const termination = await admin.put(`/api/v1/employees/${leaver.id}/termination`, {
            terminatedAt: today,
            reason: 'LAYOFF',
            version,
        });
        expect(termination.status).toBe(204);
        expect(await readSummary()).toMatchObject({
            totalActive: beforeLeaving.totalActive - 1,
            terminatedLast90Days: beforeLeaving.terminatedLast90Days + 1,
            withoutResponsible: beforeLeaving.withoutResponsible - 1,
        });
    });

    test('one employee reads with contacts, date of birth, responsibles and version', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const [adminUser, ownerUser] = await Promise.all([me(admin), me(owner)]);
        const person = groupMember(newTag(), 'Quinn');
        const [position] = await positionsOf(admin);
        const startsAt = addDays(todayIso(), -7);
        const { id } = await hire(admin, person, {
            email: person.email.toUpperCase(),
            positionId: position?.id ?? '',
            startsAt,
            bornAt: '1990-04-12',
            mobile: '+44 20 7946 0958',
            personalEmail: 'Quinn.Home@Example.com',
            linkedinUrl: 'https://www.linkedin.com/in/quinn-tester',
            telegram: 'quinn_tester',
            address: '221B Baker Street, London',
            responsibleUserIds: [adminUser.id, ownerUser.id, adminUser.id],
        });

        const profile = await profileOf(admin, id);
        expect(profile).toMatchObject({
            id,
            firstName: 'Quinn',
            lastName: person.lastName,
            email: person.email,
            role: 'EMPLOYEE',
            position: { id: position?.id, title: position?.title, category: position?.category },
            startsAt,
            bornAt: '1990-04-12',
            terminatedAt: null,
            termination: null,
            status: 'ACTIVE',
            contacts: {
                mobile: '+44 20 7946 0958',
                personalEmail: 'quinn.home@example.com',
                linkedinUrl: 'https://www.linkedin.com/in/quinn-tester',
                telegram: '@quinn_tester',
                address: '221B Baker Street, London',
            },
            version: 0,
        });
        expect(profile.userId).not.toBe(profile.id);
        expect(Date.parse(profile.createdAt)).toBeGreaterThan(Date.now() - 60_000);
        expect(profile.responsibles.map((responsible) => [responsible.id, responsible.role]).sort()).toEqual(
            [
                [adminUser.id, 'ADMIN'],
                [ownerUser.id, 'OWNER'],
            ].sort(),
        );
    });

    test('an employee without contacts reads them as null', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const { id } = await hire(admin, groupMember(newTag(), 'Rhea'), { mobile: '  ', address: '' });
        const profile = await profileOf(admin, id);
        expect(profile.bornAt).toBeNull();
        expect(profile.responsibles).toEqual([]);
        expect(profile.contacts).toEqual({
            mobile: null,
            personalEmail: null,
            linkedinUrl: null,
            telegram: null,
            address: null,
        });
    });

    test('positions list every position with its department', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const positions = await positionsOf(admin);
        expect(positions.length).toBeGreaterThan(1);
        for (const position of positions) {
            expect(position).toMatchObject({
                id: expect.any(String),
                title: expect.any(String),
                category: { id: expect.any(String), name: expect.any(String) },
            });
        }
        expect(new Set(positions.map((position) => position.id)).size).toBe(positions.length);
    });

    test('responsible candidates are the admins and owners of the company only', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hire(admin, groupMember(newTag(), 'Sami'));
        const result = await admin.get<{ content: Responsible[] }>('/api/v1/responsible-candidates');
        expect(result.status).toBe(200);
        const emails = result.body.content.map((candidate) => candidate.email);
        expect(emails).toEqual(
            expect.arrayContaining([ACCOUNTS.osdbOwner.email, ACCOUNTS.osdbAdmin.email, 'olivia.bennett@osdb.io']),
        );
        expect(emails).not.toContain(ACCOUNTS.osdbEmployee.email);
        expect(emails).not.toContain(ACCOUNTS.vortexOwner.email);
        expect(new Set(result.body.content.map((candidate) => candidate.role))).toEqual(new Set(['ADMIN', 'OWNER']));

        const sophia = await admin.get<{ content: Responsible[] }>('/api/v1/responsible-candidates?search=SOPHIA');
        expect(sophia.body.content.map((candidate) => [candidate.email, candidate.role])).toEqual([
            [ACCOUNTS.osdbOwner.email, 'OWNER'],
        ]);
        const notACandidate = await admin.get<{ content: Responsible[] }>(
            `/api/v1/responsible-candidates?search=${encodeURIComponent(employee.person.email)}`,
        );
        expect(notACandidate.body.content).toEqual([]);
        expectRefused(
            await admin.get(`/api/v1/responsible-candidates?search=${'a'.repeat(101)}`),
            400,
            'VALIDATION_FAILED',
            'search',
        );
    });

    test('employees and visitors are refused every people read', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const { id } = await hire(admin, groupMember(newTag(), 'Theo'));
        const paths = [
            '/api/v1/employees',
            '/api/v1/employees/summary',
            `/api/v1/employees/${id}`,
            '/api/v1/position-categories',
            '/api/v1/positions',
            '/api/v1/responsible-candidates',
        ];
        for (const path of paths) {
            expect((await admin.get(path)).status).toBe(200);
            expectRefused(await employee.get(path), 403, 'FORBIDDEN');
            expectRefused(await visitor.get(path), 401, 'UNAUTHORIZED');
        }
    });

    test("another company's employee answers like a missing one and never shows in its lists", async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const person = groupMember(newTag(), 'Uma');
        const { id } = await hire(admin, person);

        expectRefused(await foreignOwner.get(`/api/v1/employees/${id}`), 404, 'RESOURCE_NOT_FOUND');
        expectRefused(await admin.get(`/api/v1/employees/${UNKNOWN_ID}`), 404, 'RESOURCE_NOT_FOUND');
        expectRefused(await admin.get('/api/v1/employees/not-a-uuid'), 400, 'INVALID_PARAMETER');
        for (const status of ['ACTIVE', 'TERMINATED']) {
            const page = await listEmployees(foreignOwner, `?status=${status}&size=100`);
            expect(page.content.every((employee) => !employee.email.endsWith('@osdb.io'))).toBe(true);
        }
        expect((await listEmployees(foreignOwner, `?search=${encodeURIComponent(person.email)}`)).totalElements).toBe(
            0,
        );
        const foreignPositions = await positionsOf(foreignOwner);
        const ownPositionIds = new Set((await positionsOf(admin)).map((position) => position.id));
        expect(foreignPositions.some((position) => ownPositionIds.has(position.id))).toBe(false);
        const candidates = await foreignOwner.get<{ content: Responsible[] }>('/api/v1/responsible-candidates');
        expect(candidates.body.content.every((candidate) => candidate.email.endsWith('@vortex.io'))).toBe(true);
    });

    test('an empty search answers every active employee', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const all = await listEmployees(admin, '?size=1');
        const blank = await listEmployees(admin, '?size=1&search=%20%20');
        expect(blank.totalElements).toBe(all.totalElements);
        expect(blank.totalElements).toBeGreaterThan(0);
    });
});
