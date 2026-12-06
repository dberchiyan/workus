import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import {
    type EmployeeListItem,
    expectAuditRecorded,
    expectRefused,
    groupMember,
    hire,
    newTag,
    type Page,
    positionsOf,
    profileOf,
} from '../../support/employee-helpers.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';

interface StructurePosition {
    id: string;
    title: string;
    employeeCount: number;
    isRemovable: boolean;
    version: number;
}

interface Department {
    id: string;
    name: string;
    positions: StructurePosition[];
    version: number;
}

const structureOf = async (client: HttpClient): Promise<Department[]> => {
    const result = await client.get<{ departments: Department[] }>('/api/v1/structure');
    expect(result.status).toBe(200);
    return result.body.departments;
};

const departmentIn = (departments: Department[], id: string): Department | undefined =>
    departments.find((department) => department.id === id);

const positionIn = (departments: Department[], id: string): StructurePosition | undefined =>
    departments.flatMap((department) => department.positions).find((position) => position.id === id);

const addDepartment = async (admin: HttpClient, name: string): Promise<Department> => {
    const result = await admin.post<Department>('/api/v1/structure/departments', { name }, { idempotencyKey: true });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

const addPosition = async (admin: HttpClient, departmentId: string, title: string): Promise<StructurePosition> => {
    const result = await admin.post<StructurePosition>(
        `/api/v1/structure/departments/${departmentId}/positions`,
        { title },
        { idempotencyKey: true },
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

const holdersOf = async (admin: HttpClient, positionId: string, query = ''): Promise<Page<EmployeeListItem>> => {
    const result = await admin.get<Page<EmployeeListItem>>(
        `/api/v1/structure/positions/${positionId}/employees${query}`,
    );
    expect(result.status).toBe(200);
    return result.body;
};

test.describe('Company structure API', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the structure lists departments with their positions, head counts and versions', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const departments = await structureOf(admin);
        expect(departments.length).toBeGreaterThan(1);
        for (const department of departments) {
            expect(department).toMatchObject({ id: expect.any(String), name: expect.any(String), version: 0 });
            for (const position of department.positions) {
                expect(position).toMatchObject({
                    id: expect.any(String),
                    title: expect.any(String),
                    employeeCount: expect.any(Number),
                    isRemovable: expect.any(Boolean),
                });
            }
        }
        const pickerIds = (await positionsOf(admin)).map((position) => position.id).sort();
        expect(departments.flatMap((department) => department.positions.map((position) => position.id)).sort()).toEqual(
            pickerIds,
        );
    });

    test('a new department is added at the end, empty, and recorded', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const name = `Research ${newTag()}`;
        const department = await addDepartment(admin, `  ${name}  `);
        expect(department).toMatchObject({ name, positions: [], version: 0 });

        const departments = await structureOf(admin);
        expect(departments.at(-1)?.id).toBe(department.id);
        expectAuditRecorded([{ action: 'department.created', targetId: department.id }]);
    });

    test('department names are unique in the company, in any case, and validated', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const name = `Legal ${newTag()}`;
        await addDepartment(admin, name);

        expectRefused(
            await admin.post('/api/v1/structure/departments', { name: name.toUpperCase() }, { idempotencyKey: true }),
            409,
            'CONFLICT',
            'name',
        );
        for (const body of [{}, { name: '   ' }, { name: 'x'.repeat(101) }]) {
            expectRefused(
                await admin.post('/api/v1/structure/departments', body, { idempotencyKey: true }),
                400,
                'VALIDATION_FAILED',
                'name',
            );
        }
        expectRefused(
            await admin.post('/api/v1/structure/departments', { name: `Ops ${newTag()}` }),
            400,
            'INVALID_PARAMETER',
        );
        const matching = (await structureOf(admin)).filter(
            (department) => department.name.toLowerCase() === name.toLowerCase(),
        );
        expect(matching).toHaveLength(1);
    });

    test('another company may use the same names', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const [own, foreign] = await Promise.all([structureOf(admin), structureOf(foreignOwner)]);
        const ownNames = new Set(own.map((department) => department.name));
        const shared = foreign.filter((department) => ownNames.has(department.name));
        expect(shared.length).toBeGreaterThan(0);
        const ownIds = new Set(own.map((department) => department.id));
        expect(foreign.some((department) => ownIds.has(department.id))).toBe(false);
    });

    test('a retry with the same key adds the department once', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const name = `Finance ${newTag()}`;
        const key = randomUUID();
        const first = await admin.post<Department>('/api/v1/structure/departments', { name }, { idempotencyKey: key });
        const retry = await admin.post<Department>('/api/v1/structure/departments', { name }, { idempotencyKey: key });
        expect(first.status).toBe(200);
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual(first.body);
        expect((await structureOf(admin)).filter((department) => department.name === name)).toHaveLength(1);
    });

    test('renaming a department checks the version and the name, and an unchanged name writes nothing', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const department = await addDepartment(admin, `Support ${tag}`);
        const other = await addDepartment(admin, `Success ${tag}`);
        const path = `/api/v1/structure/departments/${department.id}`;

        expect((await admin.put(path, { name: `Care ${tag}`, version: 0 })).status).toBe(204);
        expect(departmentIn(await structureOf(admin), department.id)).toMatchObject({
            name: `Care ${tag}`,
            version: 1,
        });
        expectAuditRecorded([{ action: 'department.updated', targetId: department.id }]);

        expectRefused(await admin.put(path, { name: `Help ${tag}`, version: 0 }), 409, 'CONCURRENT_MODIFICATION');
        expectRefused(await admin.put(path, { name: other.name, version: 1 }), 409, 'CONFLICT', 'name');
        expectRefused(await admin.put(path, { name: '', version: 1 }), 400, 'VALIDATION_FAILED', 'name');
        expectRefused(await admin.put(path, { name: `Help ${tag}` }), 400, 'VALIDATION_FAILED', 'version');
        expect((await admin.put(path, { name: `Care ${tag}`, version: 1 })).status).toBe(204);
        expect(departmentIn(await structureOf(admin), department.id)).toMatchObject({
            name: `Care ${tag}`,
            version: 1,
        });
        expectRefused(
            await admin.put(`/api/v1/structure/departments/${randomUUID()}`, { name: `X ${tag}`, version: 0 }),
            404,
            'RESOURCE_NOT_FOUND',
        );
    });

    test('positions are added to a department with unique titles across the company', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const first = await addDepartment(admin, `Data ${tag}`);
        const second = await addDepartment(admin, `Platform ${tag}`);
        const position = await addPosition(admin, first.id, `Data Engineer ${tag}`);
        expect(position).toMatchObject({ title: `Data Engineer ${tag}`, employeeCount: 0, isRemovable: true });
        expect(departmentIn(await structureOf(admin), first.id)?.positions.map((item) => item.id)).toEqual([
            position.id,
        ]);
        expect((await positionsOf(admin)).find((item) => item.id === position.id)?.category).toEqual({
            id: first.id,
            name: first.name,
        });
        expectAuditRecorded([{ action: 'position.created', targetId: position.id }]);

        const path = `/api/v1/structure/departments/${second.id}/positions`;
        expectRefused(
            await admin.post(path, { title: `data engineer ${tag}` }, { idempotencyKey: true }),
            409,
            'CONFLICT',
            'title',
        );
        expectRefused(
            await admin.post(path, { title: 'x'.repeat(151) }, { idempotencyKey: true }),
            400,
            'VALIDATION_FAILED',
            'title',
        );
        expectRefused(
            await admin.post(
                `/api/v1/structure/departments/${randomUUID()}/positions`,
                { title: `Analyst ${tag}` },
                { idempotencyKey: true },
            ),
            404,
            'RESOURCE_NOT_FOUND',
        );
    });

    test('renaming a position checks the version and the title', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const department = await addDepartment(admin, `Design ${tag}`);
        const position = await addPosition(admin, department.id, `Illustrator ${tag}`);
        const other = await addPosition(admin, department.id, `Animator ${tag}`);
        const path = `/api/v1/structure/positions/${position.id}`;

        expect((await admin.put(path, { title: `Lead Illustrator ${tag}`, version: 0 })).status).toBe(204);
        expect(positionIn(await structureOf(admin), position.id)).toMatchObject({
            title: `Lead Illustrator ${tag}`,
            version: 1,
        });
        expectAuditRecorded([{ action: 'position.updated', targetId: position.id }]);
        expectRefused(await admin.put(path, { title: `Art ${tag}`, version: 0 }), 409, 'CONCURRENT_MODIFICATION');
        expectRefused(await admin.put(path, { title: other.title, version: 1 }), 409, 'CONFLICT', 'title');
        expectRefused(await admin.put(path, { title: ' ', version: 1 }), 400, 'VALIDATION_FAILED', 'title');
    });

    test('a held position shows its holders, cannot be removed, and keeps its former holders', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const department = await addDepartment(admin, `Mobile ${tag}`);
        const position = await addPosition(admin, department.id, `iOS Developer ${tag}`);
        const zoe = await hire(admin, groupMember(tag, 'Zoe'), {
            positionId: position.id,
            startsAt: addDays(todayIso(), -30),
        });
        const ali = await hire(admin, groupMember(tag, 'Ali'), { positionId: position.id });

        expect(positionIn(await structureOf(admin), position.id)).toMatchObject({
            employeeCount: 2,
            isRemovable: false,
        });
        const holders = await holdersOf(admin, position.id);
        expect(holders.totalElements).toBe(2);
        expect(holders.content.map((holder) => holder.id)).toEqual([ali.id, zoe.id]);
        const firstPage = await holdersOf(admin, position.id, '?size=1&sort=startsAt,asc');
        expect(firstPage).toMatchObject({ totalElements: 2, content: [{ id: zoe.id, status: 'ACTIVE' }] });
        expectRefused(
            await admin.get(`/api/v1/structure/positions/${position.id}/employees?sort=title,asc`),
            400,
            'INVALID_PARAMETER',
        );

        expectRefused(await admin.delete(`/api/v1/structure/positions/${position.id}`), 422, 'BUSINESS_RULE_VIOLATION');
        expectRefused(
            await admin.delete(`/api/v1/structure/departments/${department.id}`),
            422,
            'BUSINESS_RULE_VIOLATION',
        );

        const terminated = await admin.put(`/api/v1/employees/${zoe.id}/termination`, {
            terminatedAt: addDays(todayIso(), -1),
            reason: 'RESIGNATION',
            version: (await profileOf(admin, zoe.id)).version,
        });
        expect(terminated.status).toBe(204);
        expect(positionIn(await structureOf(admin), position.id)).toMatchObject({
            employeeCount: 1,
            isRemovable: false,
        });
        expect((await holdersOf(admin, position.id)).content.map((holder) => holder.id)).toEqual([ali.id]);
        expectRefused(await admin.delete(`/api/v1/structure/positions/${position.id}`), 422, 'BUSINESS_RULE_VIOLATION');

        expect(
            (
                await admin.put(`/api/v1/structure/positions/${position.id}`, {
                    title: `iOS Engineer ${tag}`,
                    version: 0,
                })
            ).status,
        ).toBe(204);
        expect((await profileOf(admin, ali.id)).position.title).toBe(`iOS Engineer ${tag}`);
    });

    test('an unused position and then its empty department are removed, and recorded', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const department = await addDepartment(admin, `Hardware ${tag}`);
        const position = await addPosition(admin, department.id, `Firmware Engineer ${tag}`);

        expect((await admin.delete(`/api/v1/structure/positions/${position.id}`)).status).toBe(204);
        expect(positionIn(await structureOf(admin), position.id)).toBeUndefined();
        expectRefused(await admin.delete(`/api/v1/structure/positions/${position.id}`), 404, 'RESOURCE_NOT_FOUND');

        expect((await admin.delete(`/api/v1/structure/departments/${department.id}`)).status).toBe(204);
        expect(departmentIn(await structureOf(admin), department.id)).toBeUndefined();
        expectRefused(await admin.delete(`/api/v1/structure/departments/${department.id}`), 404, 'RESOURCE_NOT_FOUND');
        expectAuditRecorded([
            { action: 'position.deleted', targetId: position.id },
            { action: 'department.deleted', targetId: department.id },
        ]);

        const reused = await addDepartment(admin, `Hardware ${tag}`);
        expect(reused.id).not.toBe(department.id);
    });

    test('structure changes need a plan that has them', async ({ httpAs }) => {
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const [department] = await structureOf(foreignOwner);
        const [position] = department?.positions ?? [];
        const departmentPath = `/api/v1/structure/departments/${department?.id ?? ''}`;
        const positionPath = `/api/v1/structure/positions/${position?.id ?? ''}`;

        expectRefused(
            await foreignOwner.post(
                '/api/v1/structure/departments',
                { name: `Ops ${newTag()}` },
                { idempotencyKey: true },
            ),
            403,
            'PLAN_UPGRADE_REQUIRED',
        );
        expectRefused(
            await foreignOwner.post(
                `${departmentPath}/positions`,
                { title: `Ops ${newTag()}` },
                { idempotencyKey: true },
            ),
            403,
            'PLAN_UPGRADE_REQUIRED',
        );
        expectRefused(
            await foreignOwner.put(departmentPath, { name: `Ops ${newTag()}`, version: department?.version }),
            403,
            'PLAN_UPGRADE_REQUIRED',
        );
        expectRefused(
            await foreignOwner.put(positionPath, { title: `Ops ${newTag()}`, version: position?.version }),
            403,
            'PLAN_UPGRADE_REQUIRED',
        );
        expectRefused(await foreignOwner.delete(positionPath), 403, 'PLAN_UPGRADE_REQUIRED');
        expectRefused(await foreignOwner.delete(departmentPath), 403, 'PLAN_UPGRADE_REQUIRED');
        expect((await foreignOwner.get(`${positionPath}/employees`)).status).toBe(200);
    });

    test('employees get 403, another company 404 and visitors 401', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const tag = newTag();
        const department = await addDepartment(owner, `Owners ${tag}`);
        const position = await addPosition(owner, department.id, `Chief of Staff ${tag}`);
        const departmentPath = `/api/v1/structure/departments/${department.id}`;
        const positionPath = `/api/v1/structure/positions/${position.id}`;
        type Request = (client: HttpClient) => Promise<HttpResult>;
        const companyWide: Request[] = [
            async (client) => client.get('/api/v1/structure'),
            async (client) =>
                client.post('/api/v1/structure/departments', { name: `Nope ${tag}` }, { idempotencyKey: true }),
        ];
        const byId: Request[] = [
            async (client) => client.put(departmentPath, { name: `Nope ${tag}`, version: 0 }),
            async (client) => client.delete(departmentPath),
            async (client) =>
                client.post(`${departmentPath}/positions`, { title: `Nope ${tag}` }, { idempotencyKey: true }),
            async (client) => client.get(`${positionPath}/employees`),
            async (client) => client.put(positionPath, { title: `Nope ${tag}`, version: 0 }),
            async (client) => client.delete(positionPath),
        ];
        for (const request of [...companyWide, ...byId]) {
            expectRefused(await request(employee), 403, 'FORBIDDEN');
            expectRefused(await request(visitor), 401, 'UNAUTHORIZED');
        }
        for (const request of byId) {
            expectRefused(await request(foreignOwner), 404, 'RESOURCE_NOT_FOUND');
        }
        expectRefused(await admin.get('/api/v1/structure/positions/abc/employees'), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.delete('/api/v1/structure/departments/abc'), 400, 'INVALID_PARAMETER');
        expect(departmentIn(await structureOf(admin), department.id)?.positions).toEqual([
            expect.objectContaining({ id: position.id, title: position.title, version: 0 }),
        ]);
    });
});
