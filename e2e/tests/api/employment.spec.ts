import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import {
    activityOf,
    type ApiError,
    editRequestOf,
    expectRefused,
    fieldsOf,
    groupMember,
    hire,
    type HiredEmployee,
    hireRequest,
    listEmployees,
    me,
    newTag,
    positionsOf,
    profileOf,
    type Review,
    reviewsOf,
    securityLogOf,
} from '../../support/employee-helpers.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import { STRONG_PASSWORD } from '../../support/people.ts';

const TEMPORARY_PASSWORD_LENGTH = 16;

/** Creates a review through the API (the employee's starting salary review exists already). */
const addReview = async (
    admin: HttpClient,
    employeeId: string,
    review: { reviewedAt: string; status: 'COMPLETED' | 'SCHEDULED'; responsibleUserId: string },
): Promise<Review> => {
    const result = await admin.post<Review>(
        `/api/v1/employees/${employeeId}/reviews`,
        {
            title: `Review ${review.reviewedAt}`,
            reviewedAt: review.reviewedAt,
            status: review.status,
            ...(review.status === 'COMPLETED' ? { salary: '5000' } : {}),
            responsibleUserIds: [review.responsibleUserId],
        },
        { idempotencyKey: true },
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

const terminate = async (
    admin: HttpClient,
    employeeId: string,
    terminatedAt: string,
    reason = 'RESIGNATION',
): Promise<void> => {
    const { version } = await profileOf(admin, employeeId);
    const result = await admin.put(`/api/v1/employees/${employeeId}/termination`, { terminatedAt, reason, version });
    expect(result.status, JSON.stringify(result.body)).toBe(204);
};

test.describe('Hiring', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('a hire returns a one-time password the person signs in with as an employee', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const person = groupMember(newTag(), 'Ada');
        const { id, password } = await hire(admin, person);
        expect(password).toMatch(new RegExp(`^\\S{${TEMPORARY_PASSWORD_LENGTH}}$`));

        const employee = await httpAs({ email: person.email, password });
        const account = await me(employee);
        expect(account).toMatchObject({ email: person.email, role: 'EMPLOYEE' });
        expect((await profileOf(admin, id)).userId).toBe(account.id);
    });

    test('the starting salary becomes the completed starting review dated the start day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const [adminUser, ownerUser] = await Promise.all([me(admin), me(owner)]);
        const startsAt = addDays(todayIso(), -12);

        const alone = await hire(admin, groupMember(newTag(), 'Ben'), { startsAt, startingSalary: '3150.5' });
        expect(await reviewsOf(admin, alone.id)).toEqual([
            expect.objectContaining({
                kind: 'STARTING',
                title: 'Starting salary',
                status: 'COMPLETED',
                reviewedAt: startsAt,
                salary: { amount: '3150.5000', currency: 'USD' },
                responsibles: [expect.objectContaining({ id: adminUser.id })],
            }),
        ]);

        const withOwner = await hire(admin, groupMember(newTag(), 'Cleo'), { responsibleUserIds: [ownerUser.id] });
        const [starting] = await reviewsOf(admin, withOwner.id);
        expect(starting?.responsibles.map((responsible) => responsible.id)).toEqual([ownerUser.id]);
    });

    test('every invalid field is named in the refusal', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const empty = await admin.post<ApiError>('/api/v1/employees', {}, { idempotencyKey: true });
        expect(empty.status).toBe(400);
        expect(empty.body.error).toBe('VALIDATION_FAILED');
        expect(fieldsOf(empty)).toEqual(
            ['email', 'firstName', 'lastName', 'positionId', 'startingSalary', 'startsAt'].sort(),
        );

        const [position] = await positionsOf(admin);
        const valid = hireRequest(groupMember(newTag(), 'Dora'), position?.id ?? '');
        const invalid: Record<string, unknown>[] = [
            { firstName: '   ' },
            { lastName: 'x'.repeat(101) },
            { email: 'not-an-email' },
            { email: `${'a'.repeat(250)}@x.io` },
            { positionId: 'developer' },
            { startsAt: '2026-02-30' },
            { startingSalary: '0' },
            { startingSalary: '12.345' },
            { startingSalary: '-100' },
            { startingSalary: 'lots' },
            { mobile: 'call me' },
            { personalEmail: 'home@' },
            { linkedinUrl: 'http://linkedin.com/in/someone' },
            { telegram: '@ab' },
            { address: 'x'.repeat(501) },
            { bornAt: '1899-12-31' },
            { bornAt: addDays(todayIso(), 1) },
            { responsibleUserIds: ['me'] },
            { responsibleUserIds: Array.from({ length: 11 }, () => randomUUID()) },
        ];
        for (const change of invalid) {
            const [field] = Object.keys(change);
            const result = await admin.post<ApiError>(
                '/api/v1/employees',
                { ...valid, ...change },
                { idempotencyKey: true },
            );
            expect(result.status, `${JSON.stringify(change)} → ${JSON.stringify(result.body)}`).toBe(400);
            expect(result.body.error).toBe('VALIDATION_FAILED');
            expect(fieldsOf(result).map((name) => name.split('.')[0])).toContain(field);
        }
        expect((await listEmployees(admin, `?search=${encodeURIComponent(valid.email)}`)).totalElements).toBe(0);
    });

    test('a taken email is a conflict on the email field, in any case', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const [position] = await positionsOf(admin);
        const first = groupMember(newTag(), 'Eli');
        await hire(admin, first);
        for (const email of [first.email.toUpperCase(), ACCOUNTS.osdbAdmin.email, ACCOUNTS.vortexOwner.email]) {
            const result = await admin.post(
                '/api/v1/employees',
                { ...hireRequest(groupMember(newTag(), 'Fay'), position?.id ?? ''), email },
                { idempotencyKey: true },
            );
            expectRefused(result, 409, 'CONFLICT', 'email');
        }
        expect((await listEmployees(admin, `?search=${encodeURIComponent(first.lastName)}`)).totalElements).toBe(1);
    });

    test("a position or a responsible outside the company's choices breaks a rule on that field", async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const [[position], [foreignPosition], foreignUser] = await Promise.all([
            positionsOf(admin),
            positionsOf(foreignOwner),
            me(foreignOwner),
        ]);
        const colleague = await hire(admin, groupMember(newTag(), 'Gus'));
        const colleagueUserId = (await profileOf(admin, colleague.id)).userId;
        const request = hireRequest(groupMember(newTag(), 'Hana'), position?.id ?? '');

        const cases: [Record<string, unknown>, string][] = [
            [{ positionId: foreignPosition?.id }, 'positionId'],
            [{ responsibleUserIds: [foreignUser.id] }, 'responsibleUserIds'],
            [{ responsibleUserIds: [colleagueUserId] }, 'responsibleUserIds'],
        ];
        for (const [change, field] of cases) {
            const result = await admin.post('/api/v1/employees', { ...request, ...change }, { idempotencyKey: true });
            expectRefused(result, 422, 'BUSINESS_RULE_VIOLATION', field);
        }
        expect((await listEmployees(admin, `?search=${encodeURIComponent(request.email)}`)).totalElements).toBe(0);
    });

    test('a retry with the same key replays the hire without the password and creates nobody twice', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const [position] = await positionsOf(admin);
        const request = hireRequest(groupMember(newTag(), 'Ivo'), position?.id ?? '');
        const key = randomUUID();

        const first = await admin.post<HiredEmployee>('/api/v1/employees', request, { idempotencyKey: key });
        const retry = await admin.post<HiredEmployee>('/api/v1/employees', request, { idempotencyKey: key });
        expect(first.status).toBe(200);
        expect(first.body.temporaryPassword).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual({ ...first.body, temporaryPassword: null });

        const changed = await admin.post(
            '/api/v1/employees',
            { ...request, lastName: 'Other' },
            { idempotencyKey: key },
        );
        expectRefused(changed, 409, 'IDEMPOTENCY_KEY_REUSED');
        expectRefused(await admin.post('/api/v1/employees', request), 400, 'INVALID_PARAMETER');
        expectRefused(
            await admin.post('/api/v1/employees', request, { idempotencyKey: 'not-a-uuid' }),
            400,
            'INVALID_PARAMETER',
        );
        const page = await listEmployees(admin, `?search=${encodeURIComponent(request.email)}`);
        expect(page.content.map((employee) => employee.id)).toEqual([first.body.id]);
    });

    test('only admins of a company with room on its plan hire', async ({ httpAs, visitor }) => {
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const [[position], [foreignPosition]] = await Promise.all([positionsOf(owner), positionsOf(foreignOwner)]);
        const request = hireRequest(groupMember(newTag(), 'Jay'), position?.id ?? '');

        expectRefused(await employee.post('/api/v1/employees', request, { idempotencyKey: true }), 403, 'FORBIDDEN');
        expectRefused(await visitor.post('/api/v1/employees', request, { idempotencyKey: true }), 401, 'UNAUTHORIZED');
        expectRefused(
            await foreignOwner.post(
                '/api/v1/employees',
                { ...request, positionId: foreignPosition?.id },
                { idempotencyKey: true },
            ),
            403,
            'PLAN_LIMIT_REACHED',
        );
        expect((await owner.post<HiredEmployee>('/api/v1/employees', request, { idempotencyKey: true })).status).toBe(
            200,
        );
    });
});

test.describe('Editing a profile', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('an edit saves every field, bumps the version and records what changed', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const positions = await positionsOf(admin);
        const tag = newTag();
        const { id, password } = await hire(admin, groupMember(tag, 'Kai'), { mobile: '+1 555 0100' });
        const before = await profileOf(admin, id);
        const newPosition = positions.find((position) => position.id !== before.position.id);
        const renamed = groupMember(tag, 'Kaito');

        const result = await admin.put(`/api/v1/employees/${id}`, {
            ...editRequestOf(before),
            firstName: renamed.firstName,
            email: renamed.email.toUpperCase(),
            positionId: newPosition?.id,
            telegram: 'kaito_tester',
            bornAt: '1985-01-31',
            mobile: undefined,
        });
        expect(result.status, JSON.stringify(result.body)).toBe(204);

        const after = await profileOf(admin, id);
        expect(after).toMatchObject({
            firstName: 'Kaito',
            email: renamed.email,
            position: { id: newPosition?.id },
            bornAt: '1985-01-31',
            contacts: { mobile: null, telegram: '@kaito_tester' },
            version: before.version + 1,
        });
        const [latest] = (await activityOf(admin, id)).content;
        expect(latest?.action).toBe('employee.updated');
        expect(latest?.changes).toEqual(
            expect.arrayContaining([
                { field: 'firstName', from: { kind: 'text', text: 'Kai' }, to: { kind: 'text', text: 'Kaito' } },
                {
                    field: 'email',
                    from: { kind: 'text', text: before.email },
                    to: { kind: 'text', text: renamed.email },
                },
                {
                    field: 'position',
                    from: { kind: 'text', text: before.position.title },
                    to: { kind: 'text', text: newPosition?.title },
                },
                { field: 'mobile', from: { kind: 'redacted' }, to: null },
                { field: 'telegram', from: null, to: { kind: 'redacted' } },
                { field: 'bornAt', from: null, to: { kind: 'redacted' } },
            ]),
        );
        expect(latest?.changes).toHaveLength(6);
        expect(JSON.stringify(latest?.changes)).not.toContain('kaito_tester');

        expect((await me(await httpAs({ email: renamed.email, password }))).email).toBe(renamed.email);
    });

    test('saving the profile unchanged writes nothing', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const { id } = await hire(admin, groupMember(newTag(), 'Mia'), { address: 'Main Street 1' });
        const before = await profileOf(admin, id);
        const eventsBefore = (await activityOf(admin, id)).totalElements;

        const result = await admin.put(`/api/v1/employees/${id}`, editRequestOf(before));
        expect(result.status).toBe(204);
        expect((await profileOf(admin, id)).version).toBe(before.version);
        expect((await activityOf(admin, id)).totalElements).toBe(eventsBefore);
    });

    test('a stale version, a taken email or an invalid field is refused and nothing changes', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const tag = newTag();
        const { id } = await hire(admin, groupMember(tag, 'Nia'));
        const other = await hire(admin, groupMember(tag, 'Ola'));
        const before = await profileOf(admin, id);
        const request = editRequestOf(before);

        expectRefused(
            await admin.put(`/api/v1/employees/${id}`, { ...request, firstName: 'Nina', version: before.version + 1 }),
            409,
            'CONCURRENT_MODIFICATION',
        );
        expectRefused(
            await admin.put(`/api/v1/employees/${id}`, { ...request, email: other.person.email }),
            409,
            'CONFLICT',
            'email',
        );
        expectRefused(
            await admin.put(`/api/v1/employees/${id}`, { ...request, linkedinUrl: 'linkedin' }),
            400,
            'VALIDATION_FAILED',
            'linkedinUrl',
        );
        const withoutVersion = { ...request };
        delete withoutVersion.version;
        expectRefused(await admin.put(`/api/v1/employees/${id}`, withoutVersion), 400, 'VALIDATION_FAILED', 'version');
        expect(await profileOf(admin, id)).toEqual(before);
    });

    test('moving the start day moves the starting review, unless another review is dated before it', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminUser = await me(admin);
        const today = todayIso();
        const { id } = await hire(admin, groupMember(newTag(), 'Pax'), { startsAt: addDays(today, -20) });
        const moved = await admin.put(`/api/v1/employees/${id}`, {
            ...editRequestOf(await profileOf(admin, id)),
            startsAt: addDays(today, -30),
        });
        expect(moved.status).toBe(204);
        const [starting] = await reviewsOf(admin, id);
        expect(starting).toMatchObject({ kind: 'STARTING', reviewedAt: addDays(today, -30) });
        const events = (await activityOf(admin, id, '?size=2')).content;
        expect(events.map((event) => event.action).sort()).toEqual(['employee.updated', 'review.updated']);
        expect(events.find((event) => event.action === 'review.updated')?.changes).toEqual([
            {
                field: 'reviewedAt',
                from: { kind: 'date', at: addDays(today, -20) },
                to: { kind: 'date', at: addDays(today, -30) },
            },
        ]);

        await addReview(admin, id, {
            reviewedAt: addDays(today, -10),
            status: 'COMPLETED',
            responsibleUserId: adminUser.id,
        });
        const profile = await profileOf(admin, id);
        expectRefused(
            await admin.put(`/api/v1/employees/${id}`, { ...editRequestOf(profile), startsAt: addDays(today, -5) }),
            422,
            'BUSINESS_RULE_VIOLATION',
            'startsAt',
        );
        expect((await profileOf(admin, id)).startsAt).toBe(addDays(today, -30));
        expect((await reviewsOf(admin, id)).find((review) => review.kind === 'STARTING')?.reviewedAt).toBe(
            addDays(today, -30),
        );

        const earlier = await admin.put(`/api/v1/employees/${id}`, {
            ...editRequestOf(profile),
            startsAt: addDays(today, -15),
        });
        expect(earlier.status).toBe(204);
    });

    test('the start day cannot move past the termination day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const today = todayIso();
        const { id } = await hire(admin, groupMember(newTag(), 'Rex'), { startsAt: addDays(today, -20) });
        await terminate(admin, id, addDays(today, 10));
        const profile = await profileOf(admin, id);
        expectRefused(
            await admin.put(`/api/v1/employees/${id}`, { ...editRequestOf(profile), startsAt: addDays(today, 11) }),
            422,
            'BUSINESS_RULE_VIOLATION',
            'startsAt',
        );
        expect(await profileOf(admin, id)).toEqual(profile);
    });
});

test.describe('Responsible people', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the set is replaced, recorded once, and an unchanged set writes nothing', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const [adminUser, ownerUser] = await Promise.all([me(admin), me(owner)]);
        const { id } = await hire(admin, groupMember(newTag(), 'Sia'), { responsibleUserIds: [adminUser.id] });
        const before = await profileOf(admin, id);

        const replaced = await admin.put<{ responsibles: { id: string }[]; version: number }>(
            `/api/v1/employees/${id}/responsibles`,
            { responsibleUserIds: [ownerUser.id, ownerUser.id], version: before.version },
        );
        expect(replaced.status).toBe(200);
        expect(replaced.body.responsibles.map((responsible) => responsible.id)).toEqual([ownerUser.id]);
        expect(replaced.body.version).toBe(before.version + 1);
        const [event] = (await activityOf(admin, id)).content;
        expect(event).toMatchObject({
            action: 'employee.updated',
            actor: { id: adminUser.id },
            changes: [
                {
                    field: 'responsibles',
                    from: { kind: 'people', people: [expect.objectContaining({ id: adminUser.id })] },
                    to: { kind: 'people', people: [expect.objectContaining({ id: ownerUser.id })] },
                },
            ],
        });
        const eventCount = (await activityOf(admin, id)).totalElements;

        const unchanged = await admin.put<{ version: number }>(`/api/v1/employees/${id}/responsibles`, {
            responsibleUserIds: [ownerUser.id],
            version: replaced.body.version,
        });
        expect(unchanged.status).toBe(200);
        expect(unchanged.body.version).toBe(replaced.body.version);
        expect((await activityOf(admin, id)).totalElements).toBe(eventCount);

        const cleared = await admin.put<{ responsibles: unknown[] }>(`/api/v1/employees/${id}/responsibles`, {
            responsibleUserIds: [],
            version: replaced.body.version,
        });
        expect(cleared.status).toBe(200);
        expect(cleared.body.responsibles).toEqual([]);
        expect((await profileOf(admin, id)).responsibles).toEqual([]);
    });

    test('the employee themselves, a non-admin, a foreign user or more than ten are refused', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const tag = newTag();
        const { id } = await hire(admin, groupMember(tag, 'Tor'));
        const colleague = await profileOf(admin, (await hire(admin, groupMember(tag, 'Ulf'))).id);
        const profile = await profileOf(admin, id);
        const path = `/api/v1/employees/${id}/responsibles`;
        expectRefused(
            await admin.put(path, { responsibleUserIds: [profile.userId], version: profile.version }),
            422,
            'BUSINESS_RULE_VIOLATION',
            'responsibleUserIds',
        );
        for (const userId of [colleague.userId, (await me(foreignOwner)).id, randomUUID()]) {
            expectRefused(
                await admin.put(path, { responsibleUserIds: [userId], version: profile.version }),
                422,
                'BUSINESS_RULE_VIOLATION',
                'responsibleUserIds',
            );
        }
        expectRefused(
            await admin.put(path, {
                responsibleUserIds: Array.from({ length: 11 }, () => randomUUID()),
                version: profile.version,
            }),
            400,
            'VALIDATION_FAILED',
            'responsibleUserIds',
        );
        expectRefused(
            await admin.put(path, { responsibleUserIds: [(await me(admin)).id], version: profile.version + 1 }),
            409,
            'CONCURRENT_MODIFICATION',
        );
        expect(await profileOf(admin, id)).toEqual(profile);
    });
});

test.describe('Termination', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('a planned leave keeps the person active and signed in until the day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Vic'));
        const employee = await httpAs({ email: hired.person.email, password: hired.password });
        const leavingOn = addDays(todayIso(), 30);

        await terminate(admin, hired.id, leavingOn, 'END_OF_CONTRACT');
        expect(await profileOf(admin, hired.id)).toMatchObject({
            status: 'ACTIVE',
            terminatedAt: leavingOn,
            termination: { reason: 'END_OF_CONTRACT', comment: null },
        });
        expect((await employee.get('/api/v1/auth/me')).status).toBe(200);
        const [event] = (await activityOf(admin, hired.id)).content;
        expect(event).toMatchObject({
            action: 'employee.terminated',
            changes: expect.arrayContaining([
                { field: 'terminatedAt', from: null, to: { kind: 'date', at: leavingOn } },
                {
                    field: 'terminationReason',
                    from: null,
                    to: { kind: 'terminationReason', reason: 'END_OF_CONTRACT' },
                },
            ]),
        });
    });

    test('a termination dated today ends every session and refuses the next sign-in', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Wes'));
        const employee = await httpAs({ email: hired.person.email, password: hired.password });
        const secondDevice = await httpAs({ email: hired.person.email, password: hired.password });

        await terminate(admin, hired.id, todayIso(), 'DISMISSAL');
        expect((await profileOf(admin, hired.id)).status).toBe('TERMINATED');
        expect((await employee.get('/api/v1/auth/me')).status).toBe(401);
        expect((await secondDevice.get('/api/v1/auth/me')).status).toBe(401);
        expectRefused(
            await visitor.post('/api/v1/auth/login', { email: hired.person.email, password: hired.password }),
            403,
            'ACCESS_ENDED',
        );
        expectRefused(
            await visitor.post('/api/v1/auth/login', { email: hired.person.email, password: STRONG_PASSWORD }),
            401,
            'INVALID_CREDENTIALS',
        );
        const actions = (await securityLogOf(admin, hired.id)).content.map((event) => event.action);
        expect(actions).toEqual(
            expect.arrayContaining([
                'auth.sessions_ended_on_termination',
                'auth.sign_in_refused',
                'auth.sign_in_failed',
            ]),
        );
    });

    test('a past termination makes the person a leaver at once', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const today = todayIso();
        const hired = await hire(admin, groupMember(newTag(), 'Xia'), { startsAt: addDays(today, -60) });
        await terminate(admin, hired.id, addDays(today, -5), 'LAYOFF');
        expect((await profileOf(admin, hired.id)).status).toBe('TERMINATED');
        expectRefused(
            await visitor.post('/api/v1/auth/login', { email: hired.person.email, password: hired.password }),
            403,
            'ACCESS_ENDED',
        );
    });

    test('the reason, its comment, the date and the version are checked', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const today = todayIso();
        const { id } = await hire(admin, groupMember(newTag(), 'Yan'), { startsAt: addDays(today, -10) });
        const { version } = await profileOf(admin, id);
        const path = `/api/v1/employees/${id}/termination`;
        const valid = { terminatedAt: addDays(today, 5), reason: 'RESIGNATION', version };

        expectRefused(await admin.put(path, { ...valid, reason: 'FIRED' }), 400, 'VALIDATION_FAILED', 'reason');
        expectRefused(await admin.put(path, { ...valid, reason: 'OTHER' }), 400, 'VALIDATION_FAILED', 'comment');
        expectRefused(
            await admin.put(path, { ...valid, reason: 'OTHER', comment: '   ' }),
            400,
            'VALIDATION_FAILED',
            'comment',
        );
        expectRefused(
            await admin.put(path, { ...valid, comment: 'x'.repeat(501) }),
            400,
            'VALIDATION_FAILED',
            'comment',
        );
        expectRefused(
            await admin.put(path, { ...valid, terminatedAt: 'soon' }),
            400,
            'VALIDATION_FAILED',
            'terminatedAt',
        );
        expectRefused(
            await admin.put(path, { ...valid, terminatedAt: addDays(today, -11) }),
            422,
            'BUSINESS_RULE_VIOLATION',
            'terminatedAt',
        );
        expectRefused(await admin.put(path, { ...valid, version: version + 1 }), 409, 'CONCURRENT_MODIFICATION');
        expect((await profileOf(admin, id)).terminatedAt).toBeNull();

        const onStartDay = await admin.put(path, {
            ...valid,
            terminatedAt: addDays(today, -10),
            reason: 'OTHER',
            comment: '  Moved abroad  ',
        });
        expect(onStartDay.status).toBe(204);
        expect((await profileOf(admin, id)).termination).toEqual({ reason: 'OTHER', comment: 'Moved abroad' });
    });

    test('reviews scheduled after the last day are canceled, earlier ones stay', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminUser = await me(admin);
        const today = todayIso();
        const { id } = await hire(admin, groupMember(newTag(), 'Zed'));
        const before = await addReview(admin, id, {
            reviewedAt: addDays(today, 10),
            status: 'SCHEDULED',
            responsibleUserId: adminUser.id,
        });
        const onTheDay = await addReview(admin, id, {
            reviewedAt: addDays(today, 20),
            status: 'SCHEDULED',
            responsibleUserId: adminUser.id,
        });
        const after = await addReview(admin, id, {
            reviewedAt: addDays(today, 40),
            status: 'SCHEDULED',
            responsibleUserId: adminUser.id,
        });

        await terminate(admin, id, addDays(today, 20));
        const statusOf = new Map((await reviewsOf(admin, id)).map((review) => [review.id, review.status]));
        expect([statusOf.get(before.id), statusOf.get(onTheDay.id), statusOf.get(after.id)]).toEqual([
            'SCHEDULED',
            'SCHEDULED',
            'CANCELED',
        ]);
        const canceled = (await activityOf(admin, id)).content.find(
            (event) => event.action === 'review.updated' && event.target.id === after.id,
        );
        expect(canceled?.changes).toEqual([
            {
                field: 'status',
                from: { kind: 'reviewStatus', status: 'SCHEDULED' },
                to: { kind: 'reviewStatus', status: 'CANCELED' },
            },
        ]);

        await terminate(admin, id, addDays(today, 50));
        expect((await reviewsOf(admin, id)).find((review) => review.id === after.id)?.status).toBe('CANCELED');
    });

    test('canceling the termination makes the person active and able to sign in again', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Abe'));
        const { version } = await profileOf(admin, hired.id);
        const terminated = await admin.put(`/api/v1/employees/${hired.id}/termination`, {
            terminatedAt: todayIso(),
            reason: 'OTHER',
            comment: 'Contract issue',
            version,
        });
        expect(terminated.status).toBe(204);
        const path = `/api/v1/employees/${hired.id}/termination`;
        const current = await profileOf(admin, hired.id);

        expectRefused(await admin.delete(path, { version: current.version + 1 }), 409, 'CONCURRENT_MODIFICATION');
        expectRefused(await admin.delete(path, {}), 400, 'VALIDATION_FAILED', 'version');
        expect((await admin.delete(path, { version: current.version })).status).toBe(204);

        expect(await profileOf(admin, hired.id)).toMatchObject({
            status: 'ACTIVE',
            terminatedAt: null,
            termination: null,
            version: current.version + 1,
        });
        const [event] = (await activityOf(admin, hired.id)).content;
        expect(event).toMatchObject({
            action: 'employee.termination_canceled',
            changes: expect.arrayContaining([
                { field: 'terminatedAt', from: { kind: 'date', at: todayIso() }, to: null },
                { field: 'terminationComment', from: { kind: 'text', text: 'Contract issue' }, to: null },
            ]),
        });
        const signIn = await visitor.post('/api/v1/auth/login', {
            email: hired.person.email,
            password: hired.password,
        });
        expect(signIn.status).toBe(200);

        const eventCount = (await activityOf(admin, hired.id)).totalElements;
        const { version: activeVersion } = await profileOf(admin, hired.id);
        expect((await admin.delete(path, { version: activeVersion })).status).toBe(204);
        expect((await activityOf(admin, hired.id)).totalElements).toBe(eventCount);
    });
});

test.describe('Password reset by an admin', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the new password works, the old one does not, every session ends and the log says who', async ({
        httpAs,
        visitor,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const hired = await hire(admin, groupMember(newTag(), 'Bo'));
        const employee = await httpAs({ email: hired.person.email, password: hired.password });
        const key = randomUUID();

        const reset = await admin.post<{ temporaryPassword: string | null }>(
            `/api/v1/employees/${hired.id}/password-reset`,
            undefined,
            { idempotencyKey: key },
        );
        expect(reset.status).toBe(200);
        const newPassword = reset.body.temporaryPassword ?? '';
        expect(newPassword).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
        expect(newPassword).not.toBe(hired.password);

        expect((await employee.get('/api/v1/auth/me')).status).toBe(401);
        expectRefused(
            await visitor.post('/api/v1/auth/login', { email: hired.person.email, password: hired.password }),
            401,
            'INVALID_CREDENTIALS',
        );
        expect((await me(await httpAs({ email: hired.person.email, password: newPassword }))).email).toBe(
            hired.person.email,
        );

        const replay = await admin.post<{ temporaryPassword: string | null }>(
            `/api/v1/employees/${hired.id}/password-reset`,
            undefined,
            { idempotencyKey: key },
        );
        expect(replay.status).toBe(200);
        expect(replay.body.temporaryPassword).toBeNull();
        expect((await me(await httpAs({ email: hired.person.email, password: newPassword }))).email).toBe(
            hired.person.email,
        );

        const passwordEvents = await securityLogOf(admin, hired.id, '?category=PASSWORD');
        expect(passwordEvents.content.map((event) => event.action)).toEqual(['auth.password_reset']);
        expect((await activityOf(admin, hired.id)).content.some((event) => event.action.startsWith('auth.'))).toBe(
            false,
        );
    });

    test('only an admin of the company resets, with an idempotency key', async ({ httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const hired = await hire(admin, groupMember(newTag(), 'Cy'));
        const path = `/api/v1/employees/${hired.id}/password-reset`;

        expectRefused(await employee.post(path, undefined, { idempotencyKey: true }), 403, 'FORBIDDEN');
        expectRefused(await foreignOwner.post(path, undefined, { idempotencyKey: true }), 404, 'RESOURCE_NOT_FOUND');
        expectRefused(await visitor.post(path, undefined, { idempotencyKey: true }), 401, 'UNAUTHORIZED');
        expectRefused(await admin.post(path), 400, 'INVALID_PARAMETER');
        expectRefused(
            await admin.post(`/api/v1/employees/${randomUUID()}/password-reset`, undefined, { idempotencyKey: true }),
            404,
            'RESOURCE_NOT_FOUND',
        );
        const signIn = await visitor.post('/api/v1/auth/login', {
            email: hired.person.email,
            password: hired.password,
        });
        expect(signIn.status).toBe(200);
    });
});

test.describe('Employment policies', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('employees get 403, another company 404 and visitors 401 on every employment change', async ({
        httpAs,
        visitor,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const foreignOwner = await httpAs(ACCOUNTS.vortexOwner);
        const { id } = await hire(admin, groupMember(newTag(), 'Dex'));
        const profile = await profileOf(admin, id);
        const changes: ((client: HttpClient) => Promise<HttpResult>)[] = [
            async (client) => client.put(`/api/v1/employees/${id}`, editRequestOf(profile)),
            async (client) =>
                client.put(`/api/v1/employees/${id}/responsibles`, {
                    responsibleUserIds: [],
                    version: profile.version,
                }),
            async (client) =>
                client.put(`/api/v1/employees/${id}/termination`, {
                    terminatedAt: todayIso(),
                    reason: 'RESIGNATION',
                    version: profile.version,
                }),
            async (client) => client.delete(`/api/v1/employees/${id}/termination`, { version: profile.version }),
        ];
        for (const change of changes) {
            expectRefused(await change(employee), 403, 'FORBIDDEN');
            expectRefused(await change(foreignOwner), 404, 'RESOURCE_NOT_FOUND');
            expectRefused(await change(visitor), 401, 'UNAUTHORIZED');
        }
        expectRefused(await admin.put('/api/v1/employees/nope/termination', {}), 400, 'INVALID_PARAMETER');
        expect(await profileOf(admin, id)).toEqual(profile);
    });
});
