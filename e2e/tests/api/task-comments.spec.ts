import { randomUUID } from 'node:crypto';

import { addAdministrator, codeOf, COMPANY_DOMAIN, expect, fieldsOf, test } from '../../support/company-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';
import {
    boardOf,
    columnOf,
    createTaskOk,
    memberOf,
    newTeam,
    noticesAbout,
    readTask,
    type TaskComment,
    taskPath,
} from '../../support/task-helpers.ts';

const MAX_LISTED_COMMENTS = 50;

const commentsPath = (taskId: string): string => `${taskPath(taskId)}/comments`;

const comment = async (
    client: HttpClient,
    taskId: string,
    body: string,
    idempotencyKey: string | true = true,
): Promise<HttpResult<TaskComment>> => client.post<TaskComment>(commentsPath(taskId), { body }, { idempotencyKey });

const commentOk = async (client: HttpClient, taskId: string, body: string): Promise<TaskComment> => {
    const result = await comment(client, taskId, body);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Task comments', () => {
    test('an admin and an assignee comment; the task shows them newest first with their count', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [assignee.userId] });

        const fromOwner = await commentOk(team.owner, task.id, '  Start with the checklist.  ');
        const fromAssignee = await commentOk(assignee.http, task.id, 'Done, moving on to accounts.');

        expect(fromOwner).toMatchObject({
            body: 'Start with the checklist.',
            editedAt: null,
            author: { id: team.ownerId },
        });
        expect(fromAssignee.author.id).toBe(assignee.userId);
        for (const reader of [team.owner, assignee.http]) {
            const read = await readTask(reader, task.id);
            expect(read.commentCount).toBe(2);
            expect(read.comments.map((item) => item.id)).toEqual([fromAssignee.id, fromOwner.id]);
            expect(
                columnOf(await boardOf(reader), 'BACKLOG').tasks.find((card) => card.id === task.id)?.commentCount,
            ).toBe(2);
        }
    });

    test('a body is 1–1000 characters after trimming', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const posted = await commentOk(team.owner, task.id, 'First');

        for (const body of ['', '   ', 'x'.repeat(1001)]) {
            const added = await comment(team.owner, task.id, body);
            const edited = await team.owner.put(`${commentsPath(task.id)}/${posted.id}`, { body });
            for (const result of [added, edited]) {
                expect(result.status, `${body.length} characters`).toBe(400);
                expect(codeOf(result)).toBe('VALIDATION_FAILED');
                expect(fieldsOf(result)).toEqual(['body']);
            }
        }
        expect((await comment(team.owner, task.id, 'x'.repeat(1000))).status).toBe(200);
        const read = await readTask(team.owner, task.id);
        expect(read.commentCount).toBe(2);
        expect(read.comments.find((item) => item.id === posted.id)?.body).toBe('First');
    });

    test('a retried comment with the same key adds one; the key with another body is refused', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const key = randomUUID();

        const first = await comment(team.owner, task.id, 'Noted', key);
        const retry = await comment(team.owner, task.id, 'Noted', key);
        const reused = await comment(team.owner, task.id, 'Something else', key);
        const withoutKey = await team.owner.post(commentsPath(task.id), { body: 'No key' });

        expect(first.status).toBe(200);
        expect(retry.status).toBe(200);
        expect(retry.body.id).toBe(first.body.id);
        expect(reused.status).toBe(409);
        expect(codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(withoutKey.status).toBe(400);
        expect((await readTask(team.owner, task.id)).commentCount).toBe(1);
    });

    test('only the author edits or deletes a comment: the owner, another admin and an assignee get 403', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [author, colleague] = [memberOf(team, 0), memberOf(team, 1)];
        const person = newPerson(COMPANY_DOMAIN);
        const added = await addAdministrator(team.owner, person);
        const admin = await httpAs({ email: person.email, password: added.temporaryPassword });
        const task = await createTaskOk(team.owner, { assigneeIds: [author.userId, colleague.userId] });
        const posted = await commentOk(author.http, task.id, 'Accounts are ready.');
        const path = `${commentsPath(task.id)}/${posted.id}`;

        for (const [name, caller] of [
            ['the owner', team.owner],
            ['another admin', admin],
            ['an assignee', colleague.http],
        ] as const) {
            expect.soft((await caller.put(path, { body: 'Rewritten' })).status, `${name} edits`).toBe(403);
            expect.soft((await caller.delete(path)).status, `${name} deletes`).toBe(403);
        }
        expect((await readTask(team.owner, task.id)).comments).toEqual([posted]);

        const edited = await author.http.put<TaskComment>(path, { body: 'Accounts and laptop are ready.' });
        expect(edited.status).toBe(200);
        expect(edited.body).toMatchObject({
            id: posted.id,
            body: 'Accounts and laptop are ready.',
            createdAt: posted.createdAt,
        });
        expect(edited.body.editedAt).not.toBeNull();
        expect((await author.http.delete(path)).status).toBe(204);
        expect((await readTask(team.owner, task.id)).commentCount).toBe(0);
    });

    test('a comment is reached only through its own task: elsewhere an admin gets 404 and an employee 403', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const employee = memberOf(team, 0);
        const first = await createTaskOk(team.owner, { assigneeIds: [employee.userId] });
        const second = await createTaskOk(team.owner, { assigneeIds: [employee.userId] });
        const fromOwner = await commentOk(team.owner, first.id, 'Owner note');
        const fromEmployee = await commentOk(employee.http, first.id, 'Employee note');

        expect((await team.owner.put(`${commentsPath(second.id)}/${fromOwner.id}`, { body: 'Moved' })).status).toBe(
            404,
        );
        expect((await team.owner.delete(`${commentsPath(second.id)}/${fromOwner.id}`)).status).toBe(404);
        expect(
            (await employee.http.put(`${commentsPath(second.id)}/${fromEmployee.id}`, { body: 'Moved' })).status,
        ).toBe(403);
        expect((await employee.http.delete(`${commentsPath(second.id)}/${fromEmployee.id}`)).status).toBe(403);
        expect((await readTask(team.owner, first.id)).comments.map((item) => item.body)).toEqual([
            'Employee note',
            'Owner note',
        ]);
        expect((await team.owner.delete(`${commentsPath(first.id)}/${fromOwner.id}`)).status).toBe(204);
        expect((await team.owner.delete(`${commentsPath(first.id)}/${fromOwner.id}`)).status).toBe(404);
    });

    test('comments are not audited and notify nobody', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [first, second] = [memberOf(team, 0), memberOf(team, 1)];
        const task = await createTaskOk(team.owner, { assigneeIds: [first.userId, second.userId] });

        const posted = await commentOk(first.http, task.id, 'Started today.');
        await commentOk(team.owner, task.id, 'Thanks!');
        expect(
            (await first.http.put(`${commentsPath(task.id)}/${posted.id}`, { body: 'Started yesterday.' })).status,
        ).toBe(200);

        expect((await readTask(team.owner, task.id)).history.map((entry) => entry.action)).toEqual(['task.created']);
        expect(await noticesAbout(team.owner, task.id)).toEqual([]);
        for (const assignee of [first, second]) {
            expect((await noticesAbout(assignee.http, task.id)).map((notice) => notice.type)).toEqual([
                'TASK_ASSIGNED',
            ]);
        }
    });

    test('a task lists its latest 50 comments and counts them all', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const posted: TaskComment[] = [];
        for (let index = 0; index <= MAX_LISTED_COMMENTS; index += 1) {
            posted.push(await commentOk(team.owner, task.id, `Note ${index}`));
        }

        const read = await readTask(team.owner, task.id);

        expect(read.commentCount).toBe(MAX_LISTED_COMMENTS + 1);
        expect(read.comments.map((item) => item.id)).toEqual(
            posted
                .map((item) => item.id)
                .toReversed()
                .slice(0, MAX_LISTED_COMMENTS),
        );
    });

    test('a visitor gets 401 on every comment route', async ({ visitor, httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const posted = await commentOk(team.owner, task.id, 'Members only');

        expect((await visitor.post(commentsPath(task.id), { body: 'Hi' }, { idempotencyKey: true })).status).toBe(401);
        expect((await visitor.put(`${commentsPath(task.id)}/${posted.id}`, { body: 'Hi' })).status).toBe(401);
        expect((await visitor.delete(`${commentsPath(task.id)}/${posted.id}`)).status).toBe(401);
        expect((await readTask(team.owner, task.id)).comments).toEqual([posted]);
    });
});
