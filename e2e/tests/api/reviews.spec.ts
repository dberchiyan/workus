import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import {
    activityOf,
    addReview,
    type ErrorBody,
    hireEmployee,
    listReviews,
    type Review,
    reviewBody,
    richText,
    userIdOf,
} from '../../support/review-helpers.ts';

const DOMAIN = 'osdb.io';
const FEEDBACK_LIMIT = 2000;
const TITLE_LIMIT = 150;

const MAX_RESPONSIBLES = 10;

const reviewsPath = (employeeId: string): string => `/api/v1/employees/${employeeId}/reviews`;
const reviewPath = (employeeId: string, reviewId: string): string => `${reviewsPath(employeeId)}/${reviewId}`;

/** Sends a review body and returns the refusal, so validation cases read as one line each. */
const refusedCreate = async (
    admin: HttpClient,
    employeeId: string,
    body: Record<string, unknown>,
): Promise<{ status: number; body: ErrorBody }> =>
    admin.post<ErrorBody>(reviewsPath(employeeId), body, { idempotencyKey: true });

/** The employee's starting review; fails the setup when the hire left none. */
const startingReviewOf = async (admin: HttpClient, employeeId: string): Promise<Review> => {
    const starting = (await listReviews(admin, employeeId)).body.content.find((review) => review.kind === 'STARTING');
    if (!starting) {
        throw new Error('The hire left no starting review');
    }
    return starting;
};

test.describe('Reviews API', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('a hire creates exactly one starting review, completed on the start day with the starting salary', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN, { startingSalary: '4321.56' });

        const { status, body } = await listReviews(admin, hired.id);

        expect(status).toBe(200);
        expect(body.content).toHaveLength(1);
        const [starting] = body.content;
        expect(starting).toMatchObject({
            kind: 'STARTING',
            title: 'Starting salary',
            reviewedAt: todayIso(),
            status: 'COMPLETED',
            salary: { amount: '4321.5600', currency: 'USD' },
            responsibles: [{ id: adminId, firstName: 'Marcus', lastName: 'Reid' }],
            feedback: { hr: null, teamLead: null, team: null, client: null },
            version: 0,
        });
        expect(body.salary).toEqual({
            current: { amount: '4321.5600', currency: 'USD' },
            previous: null,
            changePercent: null,
            history: [{ reviewedAt: todayIso(), salary: { amount: '4321.5600', currency: 'USD' } }],
        });
    });

    test('an admin adds a scheduled review without a salary and reads it back', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const reviewedAt = addDays(todayIso(), 45);

        const created = await admin.post<Review>(
            reviewsPath(hired.id),
            reviewBody({ title: '  Mid-year review  ', reviewedAt, responsibleUserIds: [adminId] }),
            { idempotencyKey: true },
        );

        expect(created.status).toBe(200);
        expect(created.body).toMatchObject({
            kind: 'REGULAR',
            title: 'Mid-year review',
            reviewedAt,
            status: 'SCHEDULED',
            salary: null,
            responsibles: [{ id: adminId }],
            version: 0,
        });
        const one = await admin.get<Review>(reviewPath(hired.id, created.body.id));
        expect(one.status).toBe(200);
        expect(one.body).toEqual(created.body);
        const list = await listReviews(admin, hired.id);
        expect(list.body.content.map((review) => review.id)).toEqual([created.body.id, list.body.content[1]?.id]);
        expect(list.body.content[1]?.kind).toBe('STARTING');
        expect(list.body.salary.history).toHaveLength(1);
    });

    test('the owner records a completed review; a client cannot make a second starting review', async ({ httpAs }) => {
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const ownerId = await userIdOf(owner);
        const hired = await hireEmployee(owner, DOMAIN);

        const created = await owner.post<Review>(
            reviewsPath(hired.id),
            { ...reviewBody({ status: 'COMPLETED', salary: '5000', responsibleUserIds: [ownerId] }), kind: 'STARTING' },
            { idempotencyKey: true },
        );

        expect(created.status).toBe(200);
        expect(created.body.kind).toBe('REGULAR');
        expect(created.body.salary).toEqual({ amount: '5000.0000', currency: 'USD' });
        const kinds = (await listReviews(owner, hired.id)).body.content.map((review) => review.kind);
        expect(kinds.filter((kind) => kind === 'STARTING')).toHaveLength(1);
    });

    test('validation names the field: salary, title, date, status and responsibles', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const valid = reviewBody({ responsibleUserIds: [adminId] });
        const cases: [string, Record<string, unknown>, string][] = [
            ['completed without a salary', { ...valid, status: 'COMPLETED' }, 'salary'],
            ['more than two decimals', { ...valid, status: 'COMPLETED', salary: '4321.5678' }, 'salary'],
            ['a zero salary', { ...valid, status: 'COMPLETED', salary: '0.00' }, 'salary'],
            ['a negative salary', { ...valid, status: 'COMPLETED', salary: '-4500' }, 'salary'],
            ['a salary as a JSON number', { ...valid, status: 'COMPLETED', salary: 4500 }, 'salary'],
            ['a thousands separator', { ...valid, status: 'COMPLETED', salary: '4,500' }, 'salary'],
            ['an exponent', { ...valid, status: 'COMPLETED', salary: '45e2' }, 'salary'],
            ['fourteen integer digits', { ...valid, status: 'COMPLETED', salary: '12345678901234' }, 'salary'],
            ['a blank title', { ...valid, title: '   ' }, 'title'],
            ['a title over the limit', { ...valid, title: 'x'.repeat(TITLE_LIMIT + 1) }, 'title'],
            ['an impossible date', { ...valid, reviewedAt: '2026-02-30' }, 'reviewedAt'],
            ['an unknown status', { ...valid, status: 'DONE' }, 'status'],
            ['no responsibles', { ...valid, responsibleUserIds: [] }, 'responsibleUserIds'],
            [
                'more than ten responsibles',
                { ...valid, responsibleUserIds: Array.from({ length: MAX_RESPONSIBLES + 1 }, () => adminId) },
                'responsibleUserIds',
            ],
            ['a responsible that is not a uuid', { ...valid, responsibleUserIds: ['nobody'] }, 'responsibleUserIds.0'],
        ];

        for (const [name, body, field] of cases) {
            const result = await refusedCreate(admin, hired.id, body);
            expect(result.status, name).toBe(400);
            expect(result.body.error, name).toBe('VALIDATION_FAILED');
            expect(
                result.body.details?.map((detail) => detail.field),
                name,
            ).toContain(field);
        }
        expect((await listReviews(admin, hired.id)).body.content).toHaveLength(1);
    });

    test('responsibles must be admins or owners of the company; repeats are stored once', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const vortex = await httpAs(ACCOUNTS.vortexOwner);
        const adminId = await userIdOf(admin);
        const ownerId = await userIdOf(await httpAs(ACCOUNTS.osdbOwner));
        const hired = await hireEmployee(admin, DOMAIN);
        const colleague = await hireEmployee(admin, DOMAIN);
        const outsiders = [colleague.userId, randomUUID(), await userIdOf(vortex)];

        for (const outsider of outsiders) {
            const result = await refusedCreate(
                admin,
                hired.id,
                reviewBody({ responsibleUserIds: [adminId, outsider] }),
            );
            expect(result.status).toBe(422);
            expect(result.body.error).toBe('BUSINESS_RULE_VIOLATION');
            expect(result.body.details?.[0]?.field).toBe('responsibleUserIds');
        }

        const repeated = await addReview(admin, hired.id, {
            responsibleUserIds: [...Array.from({ length: MAX_RESPONSIBLES - 1 }, () => adminId), ownerId],
        });
        expect(repeated.responsibles.map((person) => person.id).toSorted()).toEqual([adminId, ownerId].toSorted());
    });

    test('feedback accepts the whitelisted rich text and nothing else', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const rich = {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'Strong ', marks: [{ type: 'bold' }] },
                        { type: 'text', text: 'quarter', marks: [{ type: 'bold' }, { type: 'italic' }] },
                        { type: 'hardBreak' },
                        { type: 'text', text: 'Next steps:' },
                    ],
                },
                {
                    type: 'bulletList',
                    content: [
                        {
                            type: 'listItem',
                            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Lead' }] }],
                        },
                    ],
                },
                {
                    type: 'orderedList',
                    attrs: { start: 3, type: null },
                    content: [
                        {
                            type: 'listItem',
                            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mentor' }] }],
                        },
                    ],
                },
            ],
        };
        const exactlyAtLimit = richText('a'.repeat(FEEDBACK_LIMIT));
        const empty = { type: 'doc', content: [{ type: 'paragraph' }] };

        const created = await addReview(admin, hired.id, {
            responsibleUserIds: [adminId],
            feedback: { hr: rich, teamLead: exactlyAtLimit, team: empty, client: null },
        });

        expect(created.feedback).toEqual({ hr: rich, teamLead: exactlyAtLimit, team: null, client: null });
        const read = await admin.get<Review>(reviewPath(hired.id, created.id));
        expect(read.body.feedback.hr).toEqual(rich);

        const refused: [string, unknown][] = [
            ['a heading', { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [] }] }],
            [
                'a link mark',
                {
                    type: 'doc',
                    content: [
                        {
                            type: 'paragraph',
                            content: [
                                { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://x' } }] },
                            ],
                        },
                    ],
                },
            ],
            [
                'an underline mark',
                {
                    type: 'doc',
                    content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'underline' }] }] },
                    ],
                },
            ],
            ['an unknown attribute', { type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: 'left' } }] }],
            ['an image', { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://x/y.png' } }] }],
            ['HTML instead of a document', '<p>Hello</p>'],
            ['an empty document', { type: 'doc', content: [] }],
            ['text over the limit', richText('a'.repeat(FEEDBACK_LIMIT + 1))],
            [
                'text over the limit across paragraphs',
                {
                    type: 'doc',
                    content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(FEEDBACK_LIMIT) }] },
                        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
                    ],
                },
            ],
        ];
        for (const [name, doc] of refused) {
            const result = await refusedCreate(
                admin,
                hired.id,
                reviewBody({ responsibleUserIds: [adminId], feedback: { client: doc } }),
            );
            expect(result.status, name).toBe(400);
            expect(result.body.error, name).toBe('VALIDATION_FAILED');
            expect(
                result.body.details?.some((detail) => detail.field.startsWith('feedback.client')),
                name,
            ).toBe(true);
        }
    });

    test('an update needs the version read: a stale one answers 409 and changes nothing', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const ownerId = await userIdOf(await httpAs(ACCOUNTS.osdbOwner));
        const hired = await hireEmployee(admin, DOMAIN);
        const review = await addReview(admin, hired.id, { title: 'Annual', responsibleUserIds: [adminId] });
        const reviewedAt = addDays(todayIso(), 60);

        const updated = await admin.put<Review>(
            reviewPath(hired.id, review.id),
            reviewBody({
                title: 'Annual (moved)',
                reviewedAt,
                status: 'COMPLETED',
                salary: '4800.5',
                responsibleUserIds: [ownerId],
                feedback: { hr: richText('Well done') },
                version: review.version,
            }),
        );

        expect(updated.status).toBe(200);
        expect(updated.body).toMatchObject({
            id: review.id,
            title: 'Annual (moved)',
            reviewedAt,
            status: 'COMPLETED',
            salary: { amount: '4800.5000', currency: 'USD' },
            responsibles: [{ id: ownerId }],
            version: review.version + 1,
        });
        const stale = await admin.put<ErrorBody>(
            reviewPath(hired.id, review.id),
            reviewBody({ title: 'Lost update', responsibleUserIds: [adminId], version: review.version }),
        );
        expect(stale.status).toBe(409);
        expect(stale.body.error).toBe('CONCURRENT_MODIFICATION');
        const read = await admin.get<Review>(reviewPath(hired.id, review.id));
        expect(read.body.title).toBe('Annual (moved)');
        expect(read.body.version).toBe(review.version + 1);
    });

    test('responsibles are replaced as a set and an update keeps the completed-salary rule', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const ownerId = await userIdOf(await httpAs(ACCOUNTS.osdbOwner));
        const hired = await hireEmployee(admin, DOMAIN);
        const review = await addReview(admin, hired.id, { responsibleUserIds: [adminId, ownerId] });
        const body = { title: review.title, reviewedAt: review.reviewedAt, status: review.status };

        const replaced = await admin.put<Review>(reviewPath(hired.id, review.id), {
            ...body,
            responsibleUserIds: [ownerId],
            version: review.version,
        });
        expect(replaced.status).toBe(200);
        expect(replaced.body.responsibles.map((person) => person.id)).toEqual([ownerId]);

        const noSalary = await admin.put<ErrorBody>(reviewPath(hired.id, review.id), {
            ...body,
            status: 'COMPLETED',
            responsibleUserIds: [ownerId],
            version: replaced.body.version,
        });
        expect(noSalary.status).toBe(400);
        expect(noSalary.body.details?.map((detail) => detail.field)).toContain('salary');

        const noVersion = await admin.put<ErrorBody>(reviewPath(hired.id, review.id), {
            ...body,
            responsibleUserIds: [ownerId],
        });
        expect(noVersion.status).toBe(400);
        expect(noVersion.body.details?.map((detail) => detail.field)).toContain('version');
    });

    test('a deleted review is gone for good: 204, then 404, and absent from the list', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const review = await addReview(admin, hired.id, { responsibleUserIds: [adminId] });

        const deleted = await admin.delete(reviewPath(hired.id, review.id));

        expect(deleted.status).toBe(204);
        expect((await admin.get<ErrorBody>(reviewPath(hired.id, review.id))).body.error).toBe('RESOURCE_NOT_FOUND');
        expect((await listReviews(admin, hired.id)).body.content.map((item) => item.id)).not.toContain(review.id);
        const again = await admin.delete<ErrorBody>(reviewPath(hired.id, review.id));
        expect(again.status).toBe(404);
        expect(again.body.error).toBe('RESOURCE_NOT_FOUND');
    });

    test('the starting review keeps its date and status, takes a new salary and is never deleted', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN, { startingSalary: '4000' });
        const starting = await startingReviewOf(admin, hired.id);
        const body = {
            title: starting.title,
            reviewedAt: starting.reviewedAt,
            status: 'COMPLETED',
            salary: '4100',
            responsibleUserIds: [adminId],
            version: starting.version,
        };

        const moved = await admin.put<ErrorBody>(reviewPath(hired.id, starting.id), {
            ...body,
            reviewedAt: addDays(starting.reviewedAt, 1),
        });
        expect(moved.status).toBe(422);
        expect(moved.body.error).toBe('BUSINESS_RULE_VIOLATION');
        expect(moved.body.details?.[0]?.field).toBe('reviewedAt');

        const rescheduled = await admin.put<ErrorBody>(reviewPath(hired.id, starting.id), {
            ...body,
            status: 'SCHEDULED',
        });
        expect(rescheduled.status).toBe(422);
        expect(rescheduled.body.details?.[0]?.field).toBe('status');

        const raised = await admin.put<Review>(reviewPath(hired.id, starting.id), {
            ...body,
            title: 'Offer salary',
        });
        expect(raised.status).toBe(200);
        expect(raised.body).toMatchObject({ kind: 'STARTING', title: 'Offer salary', version: starting.version + 1 });
        expect((await listReviews(admin, hired.id)).body.salary.current).toEqual({
            amount: '4100.0000',
            currency: 'USD',
        });

        const deleted = await admin.delete<ErrorBody>(reviewPath(hired.id, starting.id));
        expect(deleted.status).toBe(422);
        expect(deleted.body.error).toBe('BUSINESS_RULE_VIOLATION');
        expect((await admin.get(reviewPath(hired.id, starting.id))).status).toBe(200);
    });

    test('moving the start date moves the starting review, unless a review predates it', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const start = addDays(todayIso(), -20);
        const hired = await hireEmployee(admin, DOMAIN, { startsAt: start });
        const profilePath = `/api/v1/employees/${hired.id}`;
        const profile = await admin.get<{ email: string; position: { id: string }; version: number }>(profilePath);
        const edit = (startsAt: string, version: number): Record<string, unknown> => ({
            firstName: hired.firstName,
            lastName: hired.lastName,
            email: profile.body.email,
            positionId: profile.body.position.id,
            startsAt,
            version,
        });

        const moved = await admin.put(profilePath, edit(addDays(start, 5), profile.body.version));
        expect(moved.status).toBe(204);
        const starting = (await listReviews(admin, hired.id)).body.content.find((review) => review.kind === 'STARTING');
        expect(starting?.reviewedAt).toBe(addDays(start, 5));

        await addReview(admin, hired.id, { reviewedAt: addDays(start, 7), responsibleUserIds: [adminId] });
        const refused = await admin.put<ErrorBody>(profilePath, edit(addDays(start, 10), profile.body.version + 1));
        expect(refused.status).toBe(422);
        expect(refused.body.details?.[0]?.field).toBe('startsAt');
    });

    test('a termination cancels the reviews still scheduled after the last day', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const lastDay = addDays(todayIso(), 20);
        const before = await addReview(admin, hired.id, {
            reviewedAt: addDays(lastDay, -5),
            responsibleUserIds: [adminId],
        });
        const after = await addReview(admin, hired.id, {
            reviewedAt: addDays(lastDay, 5),
            responsibleUserIds: [adminId],
        });
        const { body: profile } = await admin.get<{ version: number }>(`/api/v1/employees/${hired.id}`);

        const terminated = await admin.put(`/api/v1/employees/${hired.id}/termination`, {
            terminatedAt: lastDay,
            reason: 'RESIGNATION',
            version: profile.version,
        });

        expect(terminated.status).toBe(204);
        const statuses = new Map(
            (await listReviews(admin, hired.id)).body.content.map((review) => [review.id, review.status]),
        );
        expect(statuses.get(before.id)).toBe('SCHEDULED');
        expect(statuses.get(after.id)).toBe('CANCELED');
        const cancelEvent = (await activityOf(admin, hired.id)).find(
            (event) => event.action === 'review.updated' && event.target.id === after.id,
        );
        expect(cancelEvent?.changes).toEqual([
            {
                field: 'status',
                from: { kind: 'reviewStatus', status: 'SCHEDULED' },
                to: { kind: 'reviewStatus', status: 'CANCELED' },
            },
        ]);
    });

    test('every review change lands in the activity: created, updated (only what changed), deleted', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const actor = { id: adminId, firstName: 'Marcus', lastName: 'Reid' };
        const hired = await hireEmployee(admin, DOMAIN);
        const reviewedAt = addDays(todayIso(), 15);
        const review = await addReview(admin, hired.id, {
            title: 'Audit review',
            reviewedAt,
            status: 'COMPLETED',
            salary: '5100.25',
            responsibleUserIds: [adminId],
            feedback: { hr: richText('Private words') },
        });

        const created = (await activityOf(admin, hired.id)).find((event) => event.target.id === review.id);
        expect(created).toEqual({
            id: expect.any(String),
            occurredAt: expect.any(String),
            action: 'review.created',
            actor,
            target: { type: 'review', id: review.id, label: 'Audit review' },
            changes: [
                { field: 'title', from: null, to: { kind: 'text', text: 'Audit review' } },
                { field: 'reviewedAt', from: null, to: { kind: 'date', at: reviewedAt } },
                { field: 'status', from: null, to: { kind: 'reviewStatus', status: 'COMPLETED' } },
                { field: 'salary', from: null, to: { kind: 'money', money: { amount: '5100.2500', currency: 'USD' } } },
                { field: 'responsibles', from: null, to: { kind: 'people', people: [actor] } },
                { field: 'feedbackHr', from: null, to: { kind: 'feedback' } },
            ],
        });
        expect(JSON.stringify(created)).not.toContain('Private words');

        const same = reviewBody({
            title: 'Audit review',
            reviewedAt,
            status: 'COMPLETED',
            salary: '5100.25',
            responsibleUserIds: [adminId],
            feedback: { hr: richText('Private words') },
            version: review.version,
        });
        const unchanged = await admin.put<Review>(reviewPath(hired.id, review.id), same);
        expect(unchanged.status).toBe(200);
        const raised = await admin.put<Review>(reviewPath(hired.id, review.id), {
            ...same,
            salary: '5300',
            feedback: { hr: richText('Other words') },
            version: unchanged.body.version,
        });
        expect(raised.status).toBe(200);
        const updates = (await activityOf(admin, hired.id)).filter(
            (event) => event.action === 'review.updated' && event.target.id === review.id,
        );
        expect(updates).toHaveLength(1);
        expect(updates[0]?.changes).toEqual([
            {
                field: 'salary',
                from: { kind: 'money', money: { amount: '5100.2500', currency: 'USD' } },
                to: { kind: 'money', money: { amount: '5300.0000', currency: 'USD' } },
            },
            { field: 'feedbackHr', from: { kind: 'feedback' }, to: { kind: 'feedback' } },
        ]);

        expect((await admin.delete(reviewPath(hired.id, review.id))).status).toBe(204);
        const [latest] = await activityOf(admin, hired.id);
        expect(latest).toMatchObject({
            action: 'review.deleted',
            actor,
            target: { type: 'review', id: review.id, label: 'Audit review' },
        });
        expect(latest?.changes.find((change) => change.field === 'salary')).toEqual({
            field: 'salary',
            from: { kind: 'money', money: { amount: '5300.0000', currency: 'USD' } },
            to: null,
        });
        expect(latest?.changes.every((change) => change.to === null)).toBe(true);
    });

    test('a retried create with the same key adds one review; a reused key with another body is refused', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const hired = await hireEmployee(admin, DOMAIN);
        const key = randomUUID();
        const body = reviewBody({ title: 'Retried review', responsibleUserIds: [adminId] });

        const first = await admin.post<Review>(reviewsPath(hired.id), body, { idempotencyKey: key });
        const retry = await admin.post<Review>(reviewsPath(hired.id), body, { idempotencyKey: key });
        const reused = await admin.post<ErrorBody>(
            reviewsPath(hired.id),
            { ...body, title: 'Another review' },
            { idempotencyKey: key },
        );
        const keyless = await admin.post<ErrorBody>(reviewsPath(hired.id), body);

        expect(first.status).toBe(200);
        expect(retry.status).toBe(200);
        expect(retry.body.id).toBe(first.body.id);
        expect(reused.status).toBe(409);
        expect(reused.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(keyless.status).toBe(400);
        expect(keyless.body.error).toBe('INVALID_PARAMETER');
        const titles = (await listReviews(admin, hired.id)).body.content.map((review) => review.title);
        expect(titles.filter((title) => title === 'Retried review')).toHaveLength(1);
        expect(titles).not.toContain('Another review');
    });

    test('only admins of the company reach reviews: visitor 401, employee 403, other company 404', async ({
        httpAs,
        visitor,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await httpAs(ACCOUNTS.osdbEmployee);
        const vortex = await httpAs(ACCOUNTS.vortexOwner);
        const hired = await hireEmployee(admin, DOMAIN);
        const review = await addReview(admin, hired.id, { responsibleUserIds: [adminId] });
        const body = reviewBody({ responsibleUserIds: [adminId], version: review.version });

        expect((await visitor.get<ErrorBody>(reviewsPath(hired.id))).body.error).toBe('UNAUTHORIZED');
        expect((await visitor.get(reviewPath(hired.id, review.id))).status).toBe(401);

        const asEmployee = [
            await employee.get<ErrorBody>(reviewsPath(hired.id)),
            await employee.post<ErrorBody>(reviewsPath(hired.id), body, { idempotencyKey: true }),
            await employee.get<ErrorBody>(reviewPath(hired.id, review.id)),
            await employee.put<ErrorBody>(reviewPath(hired.id, review.id), body),
            await employee.delete<ErrorBody>(reviewPath(hired.id, review.id)),
        ];
        expect(asEmployee.map((result) => [result.status, result.body.error])).toEqual(
            Array.from({ length: asEmployee.length }, () => [403, 'FORBIDDEN']),
        );

        const asOtherCompany = [
            await vortex.get<ErrorBody>(reviewsPath(hired.id)),
            await vortex.post<ErrorBody>(reviewsPath(hired.id), body, { idempotencyKey: true }),
            await vortex.get<ErrorBody>(reviewPath(hired.id, review.id)),
            await vortex.put<ErrorBody>(reviewPath(hired.id, review.id), body),
            await vortex.delete<ErrorBody>(reviewPath(hired.id, review.id)),
        ];
        expect(asOtherCompany.map((result) => [result.status, result.body.error])).toEqual(
            Array.from({ length: asOtherCompany.length }, () => [404, 'RESOURCE_NOT_FOUND']),
        );
        const read = await admin.get<Review>(reviewPath(hired.id, review.id));
        expect(read.body.version).toBe(review.version);
    });

    test('a review is reached only under its own employee, by valid ids', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const first = await hireEmployee(admin, DOMAIN);
        const second = await hireEmployee(admin, DOMAIN);
        const review = await addReview(admin, first.id, { responsibleUserIds: [adminId] });

        const crossed = await admin.get<ErrorBody>(reviewPath(second.id, review.id));
        expect(crossed.status).toBe(404);
        const crossedDelete = await admin.delete<ErrorBody>(reviewPath(second.id, review.id));
        expect(crossedDelete.status).toBe(404);
        expect((await admin.get(reviewPath(first.id, review.id))).status).toBe(200);

        expect((await admin.get<ErrorBody>(reviewPath(first.id, randomUUID()))).body.error).toBe('RESOURCE_NOT_FOUND');
        expect((await admin.get<ErrorBody>(reviewsPath(randomUUID()))).body.error).toBe('RESOURCE_NOT_FOUND');
        const badId = await admin.get<ErrorBody>(reviewsPath('not-a-uuid'));
        expect(badId.status).toBe(400);
        expect(badId.body.error).toBe('INVALID_PARAMETER');
        expect((await admin.get<ErrorBody>(reviewPath(first.id, '42'))).body.error).toBe('INVALID_PARAMETER');
    });

    test('a company on the Starter plan has no reviews', async ({ httpAs }) => {
        const vortex = await httpAs(ACCOUNTS.vortexOwner);
        const { body } = await vortex.get<{ content: { id: string }[] }>('/api/v1/employees');
        const employeeId = body.content[0]?.id ?? '';

        const list = await vortex.get<ErrorBody>(reviewsPath(employeeId));
        const create = await vortex.post<ErrorBody>(
            reviewsPath(employeeId),
            reviewBody({ responsibleUserIds: [await userIdOf(vortex)] }),
            { idempotencyKey: true },
        );

        expect(list.status).toBe(403);
        expect(list.body.error).toBe('PLAN_UPGRADE_REQUIRED');
        expect(create.status).toBe(403);
        expect(create.body.error).toBe('PLAN_UPGRADE_REQUIRED');
    });
});
