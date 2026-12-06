import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import {
    codeOf,
    decide,
    fieldsOf,
    hireEmployee,
    type ManagedTimeOffRequest,
    notificationsAbout,
    OSDB_SECOND_ADMIN,
    type Page,
    requestTimeOffOk,
    type TimeOffComment,
    type TimeOffRequest,
    TimeOffType,
    userIdOf,
} from '../../support/time-off-helpers.ts';

const MANAGED = '/api/v1/time-off-requests';
const OWN = '/api/v1/time-off/requests';

/** An admin's comment on any request of the company. */
const adminComment = async (
    admin: HttpClient,
    requestId: string,
    body: string,
    idempotencyKey: string | true = true,
): Promise<HttpResult<TimeOffComment>> =>
    admin.post<TimeOffComment>(`${MANAGED}/${requestId}/comments`, { body }, { idempotencyKey });

/** The employee's comment on their own request. */
const ownComment = async (employee: HttpClient, requestId: string, body: string): Promise<HttpResult<TimeOffComment>> =>
    employee.post<TimeOffComment>(`${OWN}/${requestId}/comments`, { body }, { idempotencyKey: true });

/** The request as the employee sees it in their own list. */
const ownView = async (employee: HttpClient, requestId: string): Promise<TimeOffRequest | undefined> =>
    (await employee.get<Page<TimeOffRequest>>(OWN)).body.content.find((request) => request.id === requestId);

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Comments on time-off requests', () => {
    test('any admin and the employee comment; both sides see the feed and everyone else involved is told', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const [adminId, otherAdminId] = [await userIdOf(admin), await userIdOf(otherAdmin)];
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [adminId]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });

        const fromAdmin = await adminComment(otherAdmin, request.id, '  Who covers on-call?  ');
        const fromEmployee = await ownComment(employee.http, request.id, 'Alex does');

        expect(fromAdmin.status).toBe(200);
        expect(fromAdmin.body).toMatchObject({
            body: 'Who covers on-call?',
            editedAt: null,
            author: { id: otherAdminId },
        });
        expect(fromEmployee.status).toBe(200);
        expect(fromEmployee.body.author.id).toBe(employee.userId);
        const managed = await admin.get<ManagedTimeOffRequest>(`${MANAGED}/${request.id}`);
        expect(managed.body.commentCount).toBe(2);
        expect(managed.body.comments.map((comment) => comment.id)).toEqual([fromAdmin.body.id, fromEmployee.body.id]);
        expect(managed.body.history.map((entry) => entry.action)).toEqual(['CREATED']);
        const own = await ownView(employee.http, request.id);
        expect(own?.commentCount).toBe(2);
        expect(own?.comments.map((comment) => comment.body)).toEqual(['Who covers on-call?', 'Alex does']);
        expect((await notificationsAbout(employee.http, request.id)).map((notice) => notice.actor?.id)).toEqual([
            otherAdminId,
        ]);
        expect((await notificationsAbout(admin, request.id)).map((notice) => notice.type)).toEqual([
            'TIME_OFF_COMMENTED',
            'TIME_OFF_COMMENTED',
            'TIME_OFF_REQUESTED',
        ]);
        expect(await notificationsAbout(otherAdmin, request.id)).toEqual([]);
    });

    test('a closed request still takes comments', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        await decide(admin, request.id, 'rejection', { comment: 'Release week' });

        expect((await ownComment(employee.http, request.id, 'Can we talk?')).status).toBe(200);
        expect((await adminComment(admin, request.id, 'Sure')).status).toBe(200);
        expect((await ownView(employee.http, request.id))?.commentCount).toBe(2);
    });

    test('a body is 1–1000 characters', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });

        for (const body of ['', '   ', 'x'.repeat(1001)]) {
            for (const result of [
                await adminComment(admin, request.id, body),
                await ownComment(employee.http, request.id, body),
            ]) {
                expect(result.status, `${body.length} characters`).toBe(400);
                expect(codeOf(result)).toBe('VALIDATION_FAILED');
                expect(fieldsOf(result)).toEqual(['body']);
            }
        }
        expect((await adminComment(admin, request.id, 'x'.repeat(1000))).status).toBe(200);
        expect((await ownView(employee.http, request.id))?.commentCount).toBe(1);
    });

    test('a retry with the same key adds one comment; the key with another body is refused', async ({
        apiAs,
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        const key = randomUUID();

        const first = await adminComment(admin, request.id, 'Noted', key);
        const retry = await adminComment(admin, request.id, 'Noted', key);
        const reused = await adminComment(admin, request.id, 'Something else', key);
        const withoutKey = await admin.post(`${MANAGED}/${request.id}/comments`, { body: 'No key' });

        expect(retry.status).toBe(200);
        expect(retry.body.id).toBe(first.body.id);
        expect(reused.status).toBe(409);
        expect(codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(withoutKey.status).toBe(400);
        expect((await admin.get<ManagedTimeOffRequest>(`${MANAGED}/${request.id}`)).body.commentCount).toBe(1);
        expect(await notificationsAbout(employee.http, request.id)).toHaveLength(1);
    });

    test('nobody comments on a request that is not theirs to see', async ({ apiAs, httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const api = await apiAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employee = await hireEmployee({ api, httpAs }, [adminId]);
        const colleague = await hireEmployee({ api, httpAs }, [adminId]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });

        expect((await ownComment(colleague.http, request.id, 'Mine?')).status).toBe(403);
        expect((await adminComment(employee.http, request.id, 'Through the admin door')).status).toBe(403);
        expect((await ownComment(admin, request.id, 'Through the employee door')).status).toBe(403);
        expect((await adminComment(await httpAs(ACCOUNTS.vortexOwner), request.id, 'Hello')).status).toBe(404);
        expect((await adminComment(admin, randomUUID(), 'Nobody')).status).toBe(404);
        expect((await ownComment(employee.http, randomUUID(), 'Nobody')).status).toBe(403);
        expect((await adminComment(admin, 'not-a-uuid', 'Nobody')).status).toBe(400);
        expect(
            (await visitor.post(`${OWN}/${request.id}/comments`, { body: 'Hi' }, { idempotencyKey: true })).status,
        ).toBe(401);
        expect((await ownView(employee.http, request.id))?.commentCount).toBe(0);
    });
});

test.describe('Editing and deleting comments', () => {
    test('only the author edits a comment, which marks it edited', async ({ apiAs, httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        const fromAdmin = (await adminComment(admin, request.id, 'First draft')).body;
        const fromEmployee = (await ownComment(employee.http, request.id, 'Thanks')).body;
        const pathOf = (comment: TimeOffComment): string => `${MANAGED}/${request.id}/comments/${comment.id}`;

        const edited = await admin.put<TimeOffComment>(pathOf(fromAdmin), { body: '  Final text  ' });
        const editedByEmployee = await employee.http.put<TimeOffComment>(pathOf(fromEmployee), { body: 'Thank you' });

        expect(edited.status).toBe(200);
        expect(edited.body).toMatchObject({ id: fromAdmin.id, body: 'Final text', createdAt: fromAdmin.createdAt });
        expect(edited.body.editedAt).not.toBeNull();
        expect(editedByEmployee.status).toBe(200);
        expect(editedByEmployee.body.body).toBe('Thank you');
        expect((await otherAdmin.put(pathOf(fromAdmin), { body: 'Hijack' })).status).toBe(403);
        expect((await employee.http.put(pathOf(fromAdmin), { body: 'Hijack' })).status).toBe(403);
        expect((await admin.put(pathOf(fromEmployee), { body: 'Hijack' })).status).toBe(403);
        const invalid = await admin.put(pathOf(fromAdmin), { body: 'x'.repeat(1001) });
        expect(invalid.status).toBe(400);
        expect(fieldsOf(invalid)).toEqual(['body']);
        expect((await admin.put(`${MANAGED}/${randomUUID()}/comments/${fromAdmin.id}`, { body: 'Moved' })).status).toBe(
            403,
        );
        const own = await ownView(employee.http, request.id);
        expect(own?.comments.map((comment) => [comment.body, comment.editedAt === null])).toEqual([
            ['Final text', false],
            ['Thank you', false],
        ]);
    });

    test('only the author deletes a comment; the count follows', async ({ apiAs, httpAs, visitor }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const otherAdmin = await httpAs(OSDB_SECOND_ADMIN);
        const employee = await hireEmployee({ api: await apiAs(ACCOUNTS.osdbAdmin), httpAs }, [await userIdOf(admin)]);
        const day = addDays(todayIso(), 14);
        const request = await requestTimeOffOk(employee.http, {
            type: TimeOffType.DAY_OFF,
            startsAt: day,
            endsAt: addDays(day, 6),
        });
        const fromAdmin = (await adminComment(admin, request.id, 'Noted')).body;
        const fromEmployee = (await ownComment(employee.http, request.id, 'Thanks')).body;
        const pathOf = (comment: TimeOffComment): string => `${MANAGED}/${request.id}/comments/${comment.id}`;

        expect((await otherAdmin.delete(pathOf(fromAdmin))).status).toBe(403);
        expect((await employee.http.delete(pathOf(fromAdmin))).status).toBe(403);
        expect((await visitor.delete(pathOf(fromAdmin))).status).toBe(401);
        expect((await admin.delete(pathOf(fromAdmin))).status).toBe(204);
        expect((await admin.delete(pathOf(fromAdmin))).status).toBe(403);
        expect((await employee.http.delete(pathOf(fromEmployee))).status).toBe(204);

        const managed = await admin.get<ManagedTimeOffRequest>(`${MANAGED}/${request.id}`);
        expect(managed.body.commentCount).toBe(0);
        expect(managed.body.comments).toEqual([]);
    });
});
