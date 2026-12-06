import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import {
    type ActivityEvent,
    activityOf,
    editRequestOf,
    expectRefused,
    groupMember,
    hire,
    listEmployees,
    me,
    newTag,
    profileOf,
    securityLogOf,
} from '../../support/employee-helpers.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import { STRONG_PASSWORD } from '../../support/people.ts';

const ACTIVITY_HEADER = 'occurredAt,action,actor,targetType,target,changes';
const SECURITY_HEADER = 'occurredAt,action,ipAddress,userAgent,isNewDevice';

/** Six record events: hire (employee + starting review), edit, responsibles, termination and its cancellation. */
const arrangeHistory = async (admin: HttpClient, adminUserId: string): Promise<string> => {
    const tag = newTag();
    const { id } = await hire(admin, groupMember(tag, 'Ana'), { responsibleUserIds: [adminUserId] });
    const edit = await admin.put(`/api/v1/employees/${id}`, {
        ...editRequestOf(await profileOf(admin, id)),
        firstName: 'Anabel',
    });
    expect(edit.status).toBe(204);
    const cleared = await admin.put(`/api/v1/employees/${id}/responsibles`, {
        responsibleUserIds: [],
        version: (await profileOf(admin, id)).version,
    });
    expect(cleared.status).toBe(200);
    const terminated = await admin.put(`/api/v1/employees/${id}/termination`, {
        terminatedAt: addDays(todayIso(), 30),
        reason: 'RESIGNATION',
        version: (await profileOf(admin, id)).version,
    });
    expect(terminated.status).toBe(204);
    const canceled = await admin.delete(`/api/v1/employees/${id}/termination`, {
        version: (await profileOf(admin, id)).version,
    });
    expect(canceled.status).toBe(204);
    return id;
};

const idsOf = (events: ActivityEvent[]): string[] => events.map((event) => event.id);

test.describe('Employee activity and security log', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the activity lists every record change newest first, a page at a time', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const id = await arrangeHistory(admin, (await me(admin)).id);

        const all = await activityOf(admin, id);
        expect(all.totalElements).toBe(6);
        expect(all.content.map((event) => event.action).sort()).toEqual(
            [
                'employee.created',
                'employee.termination_canceled',
                'employee.terminated',
                'employee.updated',
                'employee.updated',
                'review.created',
            ].sort(),
        );
        expect(all.content[0]?.action).toBe('employee.termination_canceled');
        const instants = all.content.map((event) => Date.parse(event.occurredAt));
        expect(instants).toEqual([...instants].sort((left, right) => right - left));

        const oldestFirst = await activityOf(admin, id, '?sort=occurredAt,asc');
        expect(idsOf(oldestFirst.content)).toEqual(idsOf(all.content).reverse());

        const pages = await Promise.all(
            [0, 1, 2, 3].map(async (page) => activityOf(admin, id, `?size=2&page=${page}`)),
        );
        expect(pages.map((page) => page.content.length)).toEqual([2, 2, 2, 0]);
        expect(pages.every((page) => page.totalElements === 6)).toBe(true);
        expect(pages.flatMap((page) => idsOf(page.content))).toEqual(idsOf(all.content));

        expectRefused(await admin.get(`/api/v1/employees/${id}/activity?sort=action,asc`), 400, 'INVALID_PARAMETER');
        expectRefused(await admin.get(`/api/v1/employees/${id}/activity?size=500`), 400, 'INVALID_PARAMETER');
    });

    test('the hire event names the actor, the person and what was set', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminUser = await me(admin);
        const person = groupMember(newTag(), 'Bram');
        const startsAt = addDays(todayIso(), -2);
        const { id } = await hire(admin, person, { startsAt, responsibleUserIds: [adminUser.id] });
        const profile = await profileOf(admin, id);

        const created = (await activityOf(admin, id)).content.find((event) => event.action === 'employee.created');
        expect(created).toMatchObject({
            actor: { id: adminUser.id, firstName: 'Marcus', lastName: 'Reid' },
            target: { type: 'employee', id, label: person.fullName },
        });
        expect(created?.changes).toEqual([
            { field: 'position', from: null, to: { kind: 'text', text: profile.position.title } },
            { field: 'startsAt', from: null, to: { kind: 'date', at: startsAt } },
            {
                field: 'responsibles',
                from: null,
                to: { kind: 'people', people: [{ id: adminUser.id, firstName: 'Marcus', lastName: 'Reid' }] },
            },
        ]);
    });

    test('sign-ins and password resets go to the security log, never to the activity', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Cato'));
        const credentials = { email: hired.person.email, password: hired.password };
        const employee = await httpAs(credentials);
        expect((await employee.post('/api/v1/auth/logout')).status).toBe(200);
        await httpAs(credentials);
        expectRefused(
            await visitor.post('/api/v1/auth/login', { email: hired.person.email, password: STRONG_PASSWORD }),
            401,
            'INVALID_CREDENTIALS',
        );
        const reset = await admin.post(`/api/v1/employees/${hired.id}/password-reset`, undefined, {
            idempotencyKey: true,
        });
        expect(reset.status).toBe(200);

        const activity = await activityOf(admin, hired.id);
        expect(activity.content.map((event) => event.action).sort()).toEqual(['employee.created', 'review.created']);

        const log = await securityLogOf(admin, hired.id);
        expect(log.content.map((event) => event.action)).toEqual([
            'auth.password_reset',
            'auth.sign_in_failed',
            'auth.signed_in',
            'auth.signed_out',
            'auth.signed_in',
        ]);
        const signIns = log.content.filter((event) => event.action === 'auth.signed_in');
        expect(signIns.map((event) => event.isNewDevice)).toEqual([false, true]);
        for (const event of signIns) {
            expect(event.userAgent).toEqual(expect.any(String));
            expect(event.ip).toEqual(expect.any(String));
        }

        const byCategory = async (category: string): Promise<string[]> =>
            (await securityLogOf(admin, hired.id, `?category=${category}`)).content.map((event) => event.action);
        expect(await byCategory('SIGN_INS')).toEqual(['auth.signed_in', 'auth.signed_out', 'auth.signed_in']);
        expect(await byCategory('FAILED')).toEqual(['auth.sign_in_failed']);
        expect(await byCategory('PASSWORD')).toEqual(['auth.password_reset']);
        expect(await byCategory('SESSIONS')).toEqual([]);

        const firstPage = await securityLogOf(admin, hired.id, '?size=2');
        expect(firstPage.totalElements).toBe(5);
        expect(firstPage.content.map((event) => event.id)).toEqual(log.content.slice(0, 2).map((event) => event.id));
        expectRefused(
            await admin.get(`/api/v1/employees/${hired.id}/security-log?category=LOGINS`),
            400,
            'VALIDATION_FAILED',
            'category',
        );
    });

    test('the activity export is the whole history as CSV, contacts only as changed', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const { id } = await hire(admin, groupMember(newTag(), 'Dita'));
        const edit = await admin.put(`/api/v1/employees/${id}`, {
            ...editRequestOf(await profileOf(admin, id)),
            mobile: '+1 555 0199',
        });
        expect(edit.status).toBe(204);

        const result = await admin.get<string>(`/api/v1/employees/${id}/activity/export`);
        expect(result.status).toBe(200);
        expect(result.headers['content-type']).toMatch(/^text\/csv/);
        expect(result.headers['content-disposition']).toContain(`attachment; filename="activity-${id}.csv"`);
        const lines = result.body.trim().split(/\r?\n/);
        expect(lines[0]).toBe(ACTIVITY_HEADER);
        expect(lines).toHaveLength((await activityOf(admin, id)).totalElements + 1);
        expect(lines[1]).toContain('employee.updated,Marcus Reid,employee,');
        expect(lines[1]).toContain('mobile:  -> (changed)');
        expect(result.body).not.toContain('555 0199');
        expect(result.body).toContain('employee.created');
    });

    test('the security log export is the whole log as CSV', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Emil'));
        await httpAs({ email: hired.person.email, password: hired.password });

        const result = await admin.get<string>(`/api/v1/employees/${hired.id}/security-log/export`);
        expect(result.status).toBe(200);
        expect(result.headers['content-type']).toMatch(/^text\/csv/);
        expect(result.headers['content-disposition']).toContain(`attachment; filename="security-log-${hired.id}.csv"`);
        const lines = result.body.trim().split(/\r?\n/);
        expect(lines[0]).toBe(SECURITY_HEADER);
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain(',auth.signed_in,');
    });

    test('exports need the Business plan', async ({ httpAs }) => {
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const [ownEmployee] = (await listEmployees(foreignOwner, '?size=1')).content;
        const id = ownEmployee?.id ?? '';
        expect((await foreignOwner.get(`/api/v1/employees/${id}/activity`)).status).toBe(200);
        expectRefused(await foreignOwner.get(`/api/v1/employees/${id}/activity/export`), 403, 'PLAN_UPGRADE_REQUIRED');
        expectRefused(
            await foreignOwner.get(`/api/v1/employees/${id}/security-log/export`),
            403,
            'PLAN_UPGRADE_REQUIRED',
        );
    });

    test('employees get 403, another company or an unknown id 404 and visitors 401', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const { id } = await hire(admin, groupMember(newTag(), 'Finn'));
        const suffixes = ['activity', 'activity/export', 'security-log', 'security-log/export'];
        for (const suffix of suffixes) {
            const path = `/api/v1/employees/${id}/${suffix}`;
            expectRefused(await employee.get(path), 403, 'FORBIDDEN');
            expectRefused(await foreignOwner.get(path), 404, 'RESOURCE_NOT_FOUND');
            expectRefused(await visitor.get(path), 401, 'UNAUTHORIZED');
            expectRefused(await admin.get(`/api/v1/employees/${randomUUID()}/${suffix}`), 404, 'RESOURCE_NOT_FOUND');
            expectRefused(await admin.get(`/api/v1/employees/123/${suffix}`), 400, 'INVALID_PARAMETER');
            expect((await admin.get(path)).status).toBe(200);
        }
    });
});
