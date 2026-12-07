import { randomUUID } from 'node:crypto';

import { ACCOUNTS } from '../../support/accounts.ts';
import { addAdministrator, codeOf, COMPANY_DOMAIN, expect, fieldsOf, test } from '../../support/company-helpers.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { execSql, resetRateLimits } from '../../support/db.ts';
import { activityOf, me, profileOf } from '../../support/employee-helpers.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';
import {
    allIds,
    boardOf,
    columnOf,
    createTask,
    createTaskOk,
    editTask,
    expectInDatabase,
    expectTaskEvents,
    hireMember,
    idsIn,
    memberOf,
    newTaskTag,
    newTeam,
    noticesAbout,
    orderOf,
    placeTask,
    placeTaskOk,
    raceBehindLock,
    raceMoves,
    readTask,
    richText,
    type Task,
    TASK_COLUMNS,
    type TaskCard,
    taskPath,
    TASKS,
    tomorrow,
    yesterday,
} from '../../support/task-helpers.ts';

const OSDB = 'osdb.io';
const DONE_WINDOW_DAYS = 30;
const MAX_CARDS_PER_COLUMN = 100;
const RANK_LIMIT = 64;

/** Terminates the person as of today, which takes them out of the people a task can be given to. */
const terminate = async (admin: HttpClient, employeeId: string): Promise<void> => {
    const profile = await profileOf(admin, employeeId);
    const result = await admin.put(`/api/v1/employees/${employeeId}/termination`, {
        terminatedAt: todayIso(),
        reason: 'DISMISSAL',
        version: profile.version,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(204);
};

/** Fails unless the refusal is a 422 business rule naming the field. */
const expectRuleOn = (result: HttpResult, field: string): void => {
    expect(result.status, JSON.stringify(result.body)).toBe(422);
    expect(result.body).toMatchObject({
        error: 'BUSINESS_RULE_VIOLATION',
        details: [expect.objectContaining({ field })],
    });
};

/** Fails unless the refusal is a 400 validation failure whose details all start with the field. */
const expectInvalid = (result: HttpResult, field: string, name: string): void => {
    expect(result.status, `${name}: ${JSON.stringify(result.body)}`).toBe(400);
    expect(codeOf(result), name).toBe('VALIDATION_FAILED');
    const fields = fieldsOf(result);
    expect(fields.length, name).toBeGreaterThan(0);
    expect(
        fields.every((named) => named === field || named.startsWith(`${field}.`)),
        `${name}: ${fields.join(', ')}`,
    ).toBe(true);
};

const sortedIds = (people: readonly { id: string }[] | undefined): string[] =>
    (people ?? []).map((person) => person.id).toSorted();

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Tasks: creating and reading', () => {
    test('an admin creates a task with every field; it opens at the top of its column for admins, assignees and the linked employee', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const owner = await httpAs(ACCOUNTS.osdbOwner);
        const adminId = (await me(admin)).id;
        const assignee = await hireMember(admin, httpAs, OSDB);
        const about = await hireMember(admin, httpAs, OSDB);
        const dueAt = addDays(todayIso(), 10);
        const description = richText('Laptop, accounts, a buddy and the first-week plan.');
        const title = `Onboarding ${newTaskTag()}`;

        const result = await createTask(admin, {
            title: `  ${title}  `,
            column: 'UP_NEXT',
            priority: 'HIGH',
            description,
            dueAt,
            assigneeIds: [assignee.userId, adminId],
            linkedEmployeeId: about.employeeId,
        });

        expect(result.status, JSON.stringify(result.body)).toBe(200);
        const task = result.body;
        expect(task).toMatchObject({
            title,
            column: 'UP_NEXT',
            priority: 'HIGH',
            description,
            dueAt,
            isOverdue: false,
            linkedEmployee: { id: about.employeeId, firstName: about.person.firstName },
            commentCount: 0,
            comments: [],
            creator: { id: adminId },
            version: 0,
        });
        expect(sortedIds(task.assignees)).toEqual([assignee.userId, adminId].toSorted());
        expect(task.history.map((entry) => entry.action)).toEqual(['task.created']);
        for (const viewer of [admin, owner, assignee.http, about.http]) {
            expect(idsIn(await boardOf(viewer), 'UP_NEXT')[0]).toBe(task.id);
            expect((await readTask(viewer, task.id)).title).toBe(title);
        }
        expect((await assignee.http.get<{ content: TaskCard[] }>(`${TASKS}/assigned`)).body.content).toContainEqual(
            expect.objectContaining({ id: task.id }),
        );
        expect(
            (await about.http.get<{ content: TaskCard[] }>(`${TASKS}/assigned`)).body.content.map((card) => card.id),
        ).not.toContain(task.id);
        const tab = await admin.get<{ content: TaskCard[] }>(`/api/v1/employees/${about.employeeId}/tasks`);
        expect(tab.body.content.map((card) => card.id)).toEqual([task.id]);
    });

    test('another company’s people never see a task: not on the board, not by id, not in the profile tab or My tasks', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const assignee = await hireMember(admin, httpAs, OSDB);
        const about = await hireMember(admin, httpAs, OSDB);
        const task = await createTaskOk(admin, {
            column: 'IN_PROGRESS',
            assigneeIds: [assignee.userId],
            linkedEmployeeId: about.employeeId,
        });
        const other = await newTeam(newActiveCompany, httpAs, 1);
        const outsider = memberOf(other, 0);
        const uninvolved = await httpAs(ACCOUNTS.osdbEmployee);

        expect(allIds(await boardOf(other.owner))).not.toContain(task.id);
        expect(allIds(await boardOf(outsider.http))).not.toContain(task.id);
        expect(allIds(await boardOf(uninvolved))).not.toContain(task.id);
        expect((await other.owner.get(taskPath(task.id))).status).toBe(404);
        expect((await outsider.http.get(taskPath(task.id))).status).toBe(403);
        expect((await uninvolved.get(taskPath(task.id))).status).toBe(403);
        expect((await other.owner.get(`/api/v1/employees/${about.employeeId}/tasks`)).status).toBe(404);
        for (const viewer of [other.owner, outsider.http, uninvolved]) {
            const assigned = await viewer.get<{ content: TaskCard[] }>(`${TASKS}/assigned`);
            expect(assigned.body.content.map((card) => card.id)).not.toContain(task.id);
        }
        const unknown = await other.owner.get(taskPath(randomUUID()));
        expect({ status: unknown.status, error: codeOf(unknown) }).toEqual({
            status: 404,
            error: 'RESOURCE_NOT_FOUND',
        });
    });
});

test.describe('Tasks: validation names its field', () => {
    test('a title is 1–200 characters after trimming', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = (await me(admin)).id;

        for (const title of ['', '   ', 'x'.repeat(201)]) {
            expectInvalid(await createTask(admin, { title, assigneeIds: [adminId] }), 'title', `${title.length} chars`);
        }
        const longest = await createTaskOk(admin, { title: 'x'.repeat(200), assigneeIds: [adminId] });
        expect(longest.title).toHaveLength(200);
        expectInvalid(await editTask(admin, longest, { title: 'y'.repeat(201) }), 'title', 'edit, 201 chars');
        expect((await readTask(admin, longest.id)).version).toBe(0);
    });

    test('a task has 1–3 assignees', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const people = [(await me(admin)).id, (await me(await httpAs(ACCOUNTS.osdbOwner))).id];
        for (let index = 0; index < 2; index += 1) {
            people.push((await hireMember(admin, httpAs, OSDB)).userId);
        }

        expectInvalid(await createTask(admin, { assigneeIds: [] }), 'assigneeIds', 'no assignee');
        expectInvalid(await createTask(admin, { assigneeIds: people }), 'assigneeIds', 'four assignees');
        expectInvalid(
            await admin.post(
                TASKS,
                { title: 'No people', column: 'BACKLOG', priority: 'LOW' },
                { idempotencyKey: true },
            ),
            'assigneeIds',
            'assignees left out',
        );
        const three = await createTaskOk(admin, { assigneeIds: people.slice(0, 3) });
        expect(three.assignees).toHaveLength(3);
    });

    test('an assignee who is terminated, of another company or unknown is refused on assigneeIds', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = (await me(admin)).id;
        const leaver = await hireMember(admin, httpAs, OSDB);
        await terminate(admin, leaver.employeeId);
        const other = await newTeam(newActiveCompany, httpAs, 1);
        const title = `Refused ${newTaskTag()}`;

        for (const [name, userId] of [
            ['terminated', leaver.userId],
            ['another company’s employee', memberOf(other, 0).userId],
            ['another company’s owner', other.ownerId],
            ['unknown', randomUUID()],
        ] as const) {
            const result = await createTask(admin, { title, assigneeIds: [adminId, userId] });
            expect.soft(result.status, name).toBe(422);
            expect.soft(result.body, name).toMatchObject({
                error: 'BUSINESS_RULE_VIOLATION',
                details: [expect.objectContaining({ field: 'assigneeIds' })],
            });
        }
        expectInDatabase(`(SELECT count(*) FROM tasks WHERE title = '${title}') = 0`);
    });

    test('a linked employee of another company or unknown is refused on linkedEmployeeId', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = (await me(admin)).id;
        const other = await newTeam(newActiveCompany, httpAs, 1);

        for (const linkedEmployeeId of [memberOf(other, 0).employeeId, randomUUID()]) {
            expectRuleOn(await createTask(admin, { assigneeIds: [adminId], linkedEmployeeId }), 'linkedEmployeeId');
        }
        const task = await createTaskOk(admin, { assigneeIds: [adminId] });
        expectRuleOn(
            await editTask(admin, task, { linkedEmployeeId: memberOf(other, 0).employeeId }),
            'linkedEmployeeId',
        );
        expect(await readTask(admin, task.id)).toMatchObject({ linkedEmployee: null, version: 0 });
    });

    test('a description is whitelisted rich text of at most 2000 characters', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const assigneeIds = [(await me(admin)).id];
        const refused: [string, unknown][] = [
            ['2001 characters', richText('a'.repeat(2001))],
            [
                '2001 characters across paragraphs',
                {
                    type: 'doc',
                    content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(2000) }] },
                        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
                    ],
                },
            ],
            ['a heading', { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [] }] }],
            ['an image', { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://x/y.png' } }] }],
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
            ['HTML instead of a document', '<p>Hello</p>'],
        ];

        for (const [name, description] of refused) {
            expectInvalid(await createTask(admin, { assigneeIds, description }), 'description', name);
        }
        const longest = richText('a'.repeat(2000));
        expect((await createTaskOk(admin, { assigneeIds, description: longest })).description).toEqual(longest);
    });

    test('a column, priority and due day must be known values', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const assigneeIds = [(await me(admin)).id];
        const base = { title: `Values ${newTaskTag()}`, column: 'BACKLOG', priority: 'LOW', assigneeIds };

        for (const [field, value] of [
            ['column', 'ARCHIVE'],
            ['priority', 'CRITICAL'],
            ['dueAt', '2026-02-30'],
            ['dueAt', '06/12/2026'],
        ] as const) {
            const result = await admin.post(TASKS, { ...base, [field]: value }, { idempotencyKey: true });
            expectInvalid(result, field, `${field} = ${value}`);
        }
        expect((await admin.post(TASKS, base, { idempotencyKey: true })).status).toBe(200);
    });
});

test.describe('Tasks: idempotent create', () => {
    test('a retried create with the same Idempotency-Key makes one task, one task.created event and one notice per assignee', async ({
        httpAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const first = await hireMember(admin, httpAs, OSDB);
        const second = await hireMember(admin, httpAs, OSDB);
        const key = randomUUID();
        const input = { title: `Retry ${newTaskTag()}`, assigneeIds: [first.userId, second.userId] };

        const created = await createTask(admin, input, key);
        const retried = await createTask(admin, input, key);
        const reused = await createTask(admin, { ...input, title: `${input.title} changed` }, key);

        expect(created.status).toBe(200);
        expect(retried.status).toBe(200);
        expect(retried.body.id).toBe(created.body.id);
        expect(reused.status).toBe(409);
        expect(codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');
        expectInDatabase(`(SELECT count(*) FROM tasks WHERE title LIKE '${input.title}%') = 1`);
        expectTaskEvents(created.body.id, 'task.created', 1);
        for (const assignee of [first, second]) {
            const notices = await noticesAbout(assignee.http, created.body.id);
            expect(notices.map((notice) => notice.type)).toEqual(['TASK_ASSIGNED']);
        }
        const withoutKey = await admin.post(TASKS, { ...input, column: 'BACKLOG', priority: 'LOW' });
        expect(withoutKey.status).toBe(400);
    });

    /**
     * Both creates read the column's top before either writes: another connection holds the linked employee's row,
     * which only the task's own insert waits on, and lets go once both wait — so the two really race on every run.
     */
    test('two creates into the top of one column at once: one answers 200, the other 409 CONCURRENT_MODIFICATION', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const about = memberOf(team, 0);
        const existing = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const titles = [`Race one ${newTaskTag()}`, `Race two ${newTaskTag()}`];
        const results = await raceBehindLock(
            'SELECT id FROM employees WHERE id = $1 FOR UPDATE',
            [about.employeeId],
            titles.length,
            () =>
                titles.map((title) =>
                    createTask(team.owner, {
                        title,
                        column: 'UP_NEXT',
                        assigneeIds: [team.ownerId],
                        linkedEmployeeId: about.employeeId,
                    }),
                ),
        );

        expect(
            results.map((result) => result.status).toSorted(),
            JSON.stringify(results.map((result) => result.body)),
        ).toEqual([200, 409]);
        const loser = results.find((result) => result.status === 409);
        expect(loser?.body).toMatchObject({ error: 'CONCURRENT_MODIFICATION' });
        const winner = results.find((result) => result.status === 200)?.body;
        const loserTitle = titles.find((title) => title !== winner?.title) ?? '';
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([winner?.id, existing.id]);
        expectInDatabase(`NOT EXISTS (SELECT 1 FROM tasks WHERE title = '${loserTitle}')`);

        const retried = await createTaskOk(team.owner, {
            title: loserTitle,
            column: 'UP_NEXT',
            assigneeIds: [team.ownerId],
        });
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([retried.id, winner?.id, existing.id]);
    });
});

test.describe('Tasks: editing', () => {
    test('an edit of every field answers the new version and logs one task.updated with before → after', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 3);
        const [first, second, third] = [memberOf(team, 0), memberOf(team, 1), memberOf(team, 2)];
        const task = await createTaskOk(team.owner, {
            title: 'Draft the policy',
            priority: 'LOW',
            assigneeIds: [first.userId],
        });
        const dueAt = addDays(todayIso(), 7);

        const edited = await editTask(team.owner, task, {
            title: 'Publish the policy',
            priority: 'URGENT',
            dueAt,
            assigneeIds: [second.userId, third.userId],
            linkedEmployeeId: first.employeeId,
            description: richText('Core hours, equipment and expenses.'),
        });

        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        expect(edited.body).toMatchObject({ title: 'Publish the policy', priority: 'URGENT', dueAt, version: 1 });
        const read = await readTask(team.owner, task.id);
        expect(read.history.map((entry) => entry.action)).toEqual(['task.updated', 'task.created']);
        const [update] = read.history;
        expect(update?.actor?.id).toBe(team.ownerId);
        const changes = new Map(update?.changes.map((change) => [change.field, change]));
        expect([...changes.keys()].toSorted()).toEqual(
            ['assignees', 'description', 'dueAt', 'linkedEmployee', 'priority', 'title'].toSorted(),
        );
        expect(changes.get('title')).toMatchObject({
            from: { kind: 'text', text: 'Draft the policy' },
            to: { kind: 'text', text: 'Publish the policy' },
        });
        expect(changes.get('priority')).toMatchObject({
            from: { kind: 'taskPriority', priority: 'LOW' },
            to: { kind: 'taskPriority', priority: 'URGENT' },
        });
        expect(changes.get('dueAt')).toMatchObject({ from: null, to: { kind: 'date', at: dueAt } });
        expect(changes.get('description')).toEqual({ field: 'description', from: null, to: { kind: 'feedback' } });
        expect(changes.get('linkedEmployee')).toMatchObject({
            from: null,
            to: { kind: 'people', people: [{ id: first.userId }] },
        });
        const assignees = changes.get('assignees');
        expect(sortedIds(assignees?.from?.people as { id: string }[])).toEqual([first.userId]);
        expect(sortedIds(assignees?.to?.people as { id: string }[])).toEqual([second.userId, third.userId].toSorted());

        const cleared = await editTask(team.owner, read, { dueAt: null, description: null });
        expect(cleared.body.version).toBe(2);
        const [last] = (await readTask(team.owner, task.id)).history;
        expect(last?.changes.toSorted((a, b) => a.field.localeCompare(b.field))).toEqual([
            { field: 'description', from: { kind: 'feedback' }, to: null },
            { field: 'dueAt', from: { kind: 'date', at: dueAt }, to: null },
        ]);
    });

    test('an edit without changes writes nothing: same version, no event, no notice', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const task = await createTaskOk(team.owner, {
            priority: 'HIGH',
            dueAt: addDays(todayIso(), 3),
            description: richText('Keep it short.'),
            assigneeIds: [assignee.userId],
            linkedEmployeeId: assignee.employeeId,
        });

        const result = await editTask(team.owner, task, { title: `  ${task.title} ` });

        expect(result.status).toBe(200);
        expect(result.body.version).toBe(0);
        const read = await readTask(team.owner, task.id);
        expect(read.history.map((entry) => entry.action)).toEqual(['task.created']);
        expect(await noticesAbout(assignee.http, task.id)).toHaveLength(1);
    });

    test('an edit with a stale version answers 409 and changes nothing', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const task = await createTaskOk(team.owner, { title: 'First title', assigneeIds: [team.ownerId] });
        expect((await editTask(team.owner, task, { title: 'Second title' })).status).toBe(200);

        const stale = await editTask(team.owner, task, { title: 'Third title' });

        expect(stale.status).toBe(409);
        expect(codeOf(stale)).toBe('CONCURRENT_MODIFICATION');
        const read = await readTask(team.owner, task.id);
        expect(read).toMatchObject({ title: 'Second title', version: 1 });
        expect(read.historyCount).toBe(2);
    });

    test('an edit that keeps an assignee terminated since the task was made is refused on assigneeIds', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const leaver = memberOf(team, 0);
        const task = await createTaskOk(team.owner, { assigneeIds: [team.ownerId, leaver.userId] });
        await terminate(team.owner, leaver.employeeId);

        expectRuleOn(await editTask(team.owner, task, { title: `${task.title} renamed` }), 'assigneeIds');

        const reassigned = await editTask(team.owner, task, { assigneeIds: [team.ownerId] });
        expect(reassigned.status).toBe(200);
        expect(sortedIds(reassigned.body.assignees)).toEqual([team.ownerId]);
    });
});

test.describe('Tasks: deleting', () => {
    test('deleting answers 204; the task, its comments and assignees are gone and its history stays', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const task = await createTaskOk(team.owner, {
            assigneeIds: [assignee.userId],
            linkedEmployeeId: assignee.employeeId,
        });
        for (const author of [team.owner, assignee.http]) {
            const comment = await author.post(
                `${taskPath(task.id)}/comments`,
                { body: 'On it' },
                { idempotencyKey: true },
            );
            expect(comment.status).toBe(200);
        }

        const deleted = await team.owner.delete(taskPath(task.id));

        expect(deleted.status).toBe(204);
        expect((await team.owner.get(taskPath(task.id))).status).toBe(404);
        expect(allIds(await boardOf(team.owner))).not.toContain(task.id);
        expect(allIds(await boardOf(assignee.http))).not.toContain(task.id);
        expect((await assignee.http.get<{ content: TaskCard[] }>(`${TASKS}/assigned`)).body.content).toEqual([]);
        expect(
            (await team.owner.get<{ totalElements: number }>(`/api/v1/employees/${assignee.employeeId}/tasks`)).body
                .totalElements,
        ).toBe(0);
        expectInDatabase(
            `NOT EXISTS (SELECT 1 FROM task_comments WHERE task_id = '${task.id}') ` +
                `AND NOT EXISTS (SELECT 1 FROM task_assignees WHERE task_id = '${task.id}')`,
        );
        expectTaskEvents(task.id, 'task.created', 1);
        expectTaskEvents(task.id, 'task.deleted', 1);
        expect((await team.owner.delete(taskPath(task.id))).status).toBe(404);
    });
});

test.describe('Tasks: moves', () => {
    test('a task moves from every column to every other column, each move logged with its columns', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        let card: { id: string; version: number } = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        let current = 0;
        const expected: string[] = [];

        for (let step = 1; step < TASK_COLUMNS.length; step += 1) {
            for (let move = 0; move < TASK_COLUMNS.length; move += 1) {
                const from = TASK_COLUMNS[current] ?? 'BACKLOG';
                current = (current + step) % TASK_COLUMNS.length;
                const to = TASK_COLUMNS[current] ?? 'BACKLOG';
                const moved = await placeTaskOk(team.owner, card, { column: to });
                expect(moved.column, `${from} → ${to}`).toBe(to);
                expect(idsIn(await boardOf(team.owner), to), `${from} → ${to}`).toContain(card.id);
                expected.push(`${from} → ${to}`);
                card = moved;
            }
        }

        const read = await readTask(team.owner, card.id);
        expect(new Set(expected).size).toBe(TASK_COLUMNS.length * (TASK_COLUMNS.length - 1));
        expect(read.historyCount).toBe(expected.length + 1);
        const logged = read.history
            .filter((entry) => entry.action === 'task.moved')
            .map((entry) => {
                const [change] = entry.changes;
                return `${String(change?.from?.column)} → ${String(change?.to?.column)}`;
            });
        expect(logged).toEqual(expected.toReversed());
    });

    test('placing between two named neighbours puts the card exactly there, and the order survives a re-read', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const make = async (column: 'BACKLOG' | 'UP_NEXT'): Promise<Task> =>
            createTaskOk(team.owner, { column, assigneeIds: [team.ownerId] });
        const a = await make('UP_NEXT');
        const b = await make('UP_NEXT');
        const c = await make('UP_NEXT');
        let x: TaskCard = await make('BACKLOG');
        const order = async (): Promise<string[]> => idsIn(await boardOf(team.owner), 'UP_NEXT');
        expect(await order()).toEqual([c.id, b.id, a.id]);

        x = await placeTaskOk(team.owner, x, { column: 'UP_NEXT', afterTaskId: c.id, beforeTaskId: b.id });
        expect(await order()).toEqual([c.id, x.id, b.id, a.id]);

        x = await placeTaskOk(team.owner, x, { column: 'UP_NEXT', afterTaskId: a.id });
        expect(await order()).toEqual([c.id, b.id, a.id, x.id]);

        x = await placeTaskOk(team.owner, x, { column: 'UP_NEXT', beforeTaskId: c.id });
        expect(await order()).toEqual([x.id, c.id, b.id, a.id]);

        x = await placeTaskOk(team.owner, x, { column: 'UP_NEXT', afterTaskId: b.id, beforeTaskId: a.id });
        expect(await order()).toEqual([c.id, b.id, x.id, a.id]);
        expect(await order()).toEqual([c.id, b.id, x.id, a.id]);
        const reorders = (await readTask(team.owner, x.id)).history.filter((entry) => entry.action === 'task.moved');
        expect(reorders.map((entry) => entry.changes)).toEqual([
            [],
            [],
            [],
            [
                {
                    field: 'column',
                    from: { kind: 'taskColumn', column: 'BACKLOG' },
                    to: { kind: 'taskColumn', column: 'UP_NEXT' },
                },
            ],
        ]);
    });

    test('a repeat of the same move answers 200 with no new version and no event', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const a = await createTaskOk(team.owner, { column: 'REVIEW', assigneeIds: [team.ownerId] });
        const b = await createTaskOk(team.owner, { column: 'REVIEW', assigneeIds: [team.ownerId] });
        const x = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const placement = { column: 'REVIEW', afterTaskId: b.id, beforeTaskId: a.id } as const;
        const moved = await placeTaskOk(team.owner, x, placement);

        const repeated = await placeTask(team.owner, x, placement);
        const repeatedWithNewVersion = await placeTask(team.owner, moved, placement);

        for (const result of [repeated, repeatedWithNewVersion]) {
            expect(result.status).toBe(200);
            expect(result.body).toMatchObject({ column: 'REVIEW', version: moved.version });
        }
        expect(moved.version).toBe(1);
        expect((await readTask(team.owner, x.id)).historyCount).toBe(2);
        expect(idsIn(await boardOf(team.owner), 'REVIEW')).toEqual([b.id, x.id, a.id]);
    });

    test('a move with a stale version answers 409 and the card stays', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const x = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const moved = await placeTaskOk(team.owner, x, { column: 'IN_PROGRESS' });

        const stale = await placeTask(team.owner, x, { column: 'DONE' });

        expect(stale.status).toBe(409);
        expect(codeOf(stale)).toBe('CONCURRENT_MODIFICATION');
        expect(await readTask(team.owner, x.id)).toMatchObject({ column: 'IN_PROGRESS', version: moved.version });
    });

    test('two moves into the same gap at once: one answers 200, the other 409, and a retry lands next to it', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const a = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const b = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const x = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const y = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const gap = { column: 'UP_NEXT', afterTaskId: b.id, beforeTaskId: a.id } as const;

        const results = await raceMoves([x.id, y.id], () => [
            placeTask(team.owner, x, gap),
            placeTask(team.owner, y, gap),
        ]);

        expect(results.map((result) => result.status).toSorted()).toEqual([200, 409]);
        expect(results.find((result) => result.status === 409)?.body).toMatchObject({
            error: 'CONCURRENT_MODIFICATION',
        });
        const winnerIndex = results.findIndex((result) => result.status === 200);
        const [winner, other] = [[x, y][winnerIndex] ?? x, [x, y][1 - winnerIndex] ?? y];
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([b.id, winner.id, a.id]);
        expect((await readTask(team.owner, other.id)).column).toBe('BACKLOG');

        await placeTaskOk(team.owner, await readTask(team.owner, other.id), gap);
        expect(orderOf(await boardOf(team.owner), 'UP_NEXT', [a.id, b.id])).toEqual([b.id, a.id]);
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toHaveLength(4);
    });

    test('a neighbour that is the card itself, unknown, in another column or out of order is refused on its field', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const employee = memberOf(team, 0);
        const a = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [employee.userId] });
        const b = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [employee.userId] });
        const hidden = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const elsewhere = await createTaskOk(team.owner, { column: 'IN_PROGRESS', assigneeIds: [employee.userId] });
        const x = await createTaskOk(team.owner, { assigneeIds: [employee.userId] });

        for (const [name, client, placement, field] of [
            ['the card itself', team.owner, { column: 'BACKLOG', afterTaskId: x.id }, 'afterTaskId'],
            ['an unknown after', team.owner, { column: 'UP_NEXT', afterTaskId: randomUUID() }, 'afterTaskId'],
            ['an unknown before', team.owner, { column: 'UP_NEXT', beforeTaskId: randomUUID() }, 'beforeTaskId'],
            ['a card of another column', team.owner, { column: 'UP_NEXT', afterTaskId: elsewhere.id }, 'afterTaskId'],
            [
                'after below before',
                team.owner,
                { column: 'UP_NEXT', afterTaskId: a.id, beforeTaskId: b.id },
                'beforeTaskId',
            ],
            [
                'after equal to before',
                team.owner,
                { column: 'UP_NEXT', afterTaskId: b.id, beforeTaskId: b.id },
                'beforeTaskId',
            ],
            [
                'a card the employee cannot see',
                employee.http,
                { column: 'UP_NEXT', afterTaskId: hidden.id },
                'afterTaskId',
            ],
        ] as const) {
            const result = await placeTask(client, x, placement);
            expect.soft(result.status, name).toBe(422);
            expect.soft(result.body, name).toMatchObject({ details: [expect.objectContaining({ field })] });
        }
        expect(await readTask(team.owner, x.id)).toMatchObject({ column: 'BACKLOG', version: 0, historyCount: 1 });
        expect((await placeTask(team.owner, x, { column: 'UP_NEXT', afterTaskId: hidden.id })).status).toBe(200);
    });

    test('an employee moves the tasks given to them between columns and reorders them inside a column', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const employee = memberOf(team, 0);
        const make = async (): Promise<Task> =>
            createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [employee.userId] });
        const first = await make();
        const second = await make();
        const third = await make();
        expect(idsIn(await boardOf(employee.http), 'UP_NEXT')).toEqual([third.id, second.id, first.id]);

        const reordered = await placeTaskOk(employee.http, first, {
            column: 'UP_NEXT',
            afterTaskId: third.id,
            beforeTaskId: second.id,
        });
        expect(idsIn(await boardOf(employee.http), 'UP_NEXT')).toEqual([third.id, first.id, second.id]);

        await placeTaskOk(employee.http, reordered, { column: 'IN_PROGRESS' });
        const board = await boardOf(employee.http);
        expect(idsIn(board, 'UP_NEXT')).toEqual([third.id, second.id]);
        expect(idsIn(board, 'IN_PROGRESS')).toEqual([first.id]);
        expect((await readTask(team.owner, first.id)).history[0]?.actor?.id).toBe(employee.userId);
    });

    test('Done shows only tasks moved in within the last 30 days; every column answers at most 100 cards and its total', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const recent = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const old = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        await placeTaskOk(team.owner, recent, { column: 'DONE' });
        await placeTaskOk(team.owner, old, { column: 'DONE' });
        execSql(`UPDATE tasks SET done_at = done_at - interval '${DONE_WINDOW_DAYS + 1} days' WHERE id = '${old.id}';`);
        const backlog: string[] = [];
        for (let index = 0; index <= MAX_CARDS_PER_COLUMN; index += 1) {
            backlog.push((await createTaskOk(team.owner, { title: `Card ${index}`, assigneeIds: [team.ownerId] })).id);
        }

        const board = await boardOf(team.owner);

        expect(board.columns.map((column) => column.column)).toEqual([...TASK_COLUMNS]);
        expect(columnOf(board, 'DONE')).toMatchObject({ totalElements: 1, tasks: [{ id: recent.id }] });
        expect(columnOf(board, 'BACKLOG').totalElements).toBe(MAX_CARDS_PER_COLUMN + 1);
        expect(idsIn(board, 'BACKLOG')).toEqual(backlog.toReversed().slice(0, MAX_CARDS_PER_COLUMN));
        expect((await readTask(team.owner, old.id)).column).toBe('DONE');
    });

    test('reordering inside Done keeps when the task was done; leaving Done clears it', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const first = await placeTaskOk(team.owner, await createTaskOk(team.owner, { assigneeIds: [team.ownerId] }), {
            column: 'DONE',
        });
        const second = await placeTaskOk(team.owner, await createTaskOk(team.owner, { assigneeIds: [team.ownerId] }), {
            column: 'DONE',
        });
        execSql(`UPDATE tasks SET done_at = done_at - interval '20 days' WHERE id = '${first.id}';`);

        const reordered = await placeTaskOk(team.owner, first, { column: 'DONE', afterTaskId: second.id });

        expect(idsIn(await boardOf(team.owner), 'DONE')).toEqual([second.id, first.id]);
        expectInDatabase(`(SELECT done_at < updated_at - interval '19 days' FROM tasks WHERE id = '${first.id}')`);
        const reopened = await placeTaskOk(team.owner, reordered, { column: 'REVIEW' });
        expectInDatabase(`(SELECT done_at IS NULL FROM tasks WHERE id = '${first.id}')`);
        await placeTaskOk(team.owner, reopened, { column: 'DONE' });
        expectInDatabase(
            `(SELECT abs(extract(epoch FROM updated_at - done_at)) < 60 FROM tasks WHERE id = '${first.id}')`,
        );
    });

    test('a move whose rank would outgrow its limit re-ranks the column and still lands where asked', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 0);
        const lower = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const upper = await createTaskOk(team.owner, { column: 'UP_NEXT', assigneeIds: [team.ownerId] });
        const x = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        const longest = 'i'.repeat(RANK_LIMIT);
        execSql(
            `UPDATE tasks SET rank = CASE id WHEN '${upper.id}' THEN '${longest}' ` +
                `ELSE '${longest.slice(1)}j' END WHERE id IN ('${upper.id}', '${lower.id}');`,
        );
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([upper.id, lower.id]);

        const moved = await placeTask(team.owner, x, {
            column: 'UP_NEXT',
            afterTaskId: upper.id,
            beforeTaskId: lower.id,
        });

        expect(moved.status, JSON.stringify(moved.body)).toBe(200);
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([upper.id, x.id, lower.id]);
        expectInDatabase(
            `(SELECT max(length(rank)) FROM tasks WHERE organisation_id = '${team.company.id}' ` +
                `AND board_column = 'UP_NEXT') < ${RANK_LIMIT}`,
        );
        const y = await createTaskOk(team.owner, { assigneeIds: [team.ownerId] });
        await placeTaskOk(team.owner, y, { column: 'UP_NEXT', afterTaskId: x.id, beforeTaskId: lower.id });
        expect(idsIn(await boardOf(team.owner), 'UP_NEXT')).toEqual([upper.id, x.id, y.id, lower.id]);
    });
});

test.describe('Tasks: filters and lists', () => {
    test('filters Mine, assignee, linked employee, priority and overdue narrow the board; employees see their own only', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [first, second] = [memberOf(team, 0), memberOf(team, 1)];
        const overdue = await createTaskOk(team.owner, {
            column: 'UP_NEXT',
            priority: 'HIGH',
            dueAt: yesterday(),
            assigneeIds: [team.ownerId],
        });
        const linked = await createTaskOk(team.owner, {
            priority: 'LOW',
            dueAt: tomorrow(),
            assigneeIds: [first.userId],
            linkedEmployeeId: second.employeeId,
        });
        const shared = await createTaskOk(team.owner, {
            column: 'IN_PROGRESS',
            priority: 'HIGH',
            assigneeIds: [first.userId, team.ownerId],
        });
        const doneLate = await createTaskOk(team.owner, { dueAt: yesterday(), assigneeIds: [second.userId] });
        await placeTaskOk(team.owner, doneLate, { column: 'DONE' });
        const dueToday = await createTaskOk(team.owner, { dueAt: todayIso(), assigneeIds: [second.userId] });
        const ids = async (client: HttpClient, query = ''): Promise<string[]> =>
            allIds(await boardOf(client, query)).toSorted();
        const sorted = (...tasks: { id: string }[]): string[] => tasks.map((task) => task.id).toSorted();

        expect(await ids(team.owner)).toEqual(sorted(overdue, linked, shared, doneLate, dueToday));
        expect(await ids(team.owner, '?mine=true')).toEqual(sorted(overdue, shared));
        expect(await ids(team.owner, `?assigneeId=${first.userId}`)).toEqual(sorted(linked, shared));
        expect(await ids(team.owner, `?linkedEmployeeId=${second.employeeId}`)).toEqual(sorted(linked));
        expect(await ids(team.owner, '?priority=HIGH')).toEqual(sorted(overdue, shared));
        expect(await ids(team.owner, '?isOverdue=true')).toEqual(sorted(overdue));
        expect(await ids(team.owner, '?mine=true&priority=HIGH&isOverdue=true')).toEqual(sorted(overdue));
        expect(await ids(team.owner, '?isOverdue=false')).toEqual(await ids(team.owner));
        expect(await ids(first.http)).toEqual(sorted(linked, shared));
        expect(await ids(second.http)).toEqual(sorted(linked, doneLate, dueToday));
        expect(await ids(second.http, '?mine=true')).toEqual(sorted(doneLate, dueToday));

        const board = await boardOf(team.owner, '?isOverdue=true');
        expect(board.columns.map((column) => column.totalElements)).toEqual([0, 1, 0, 0, 0]);
        const cards = new Map(
            (await boardOf(team.owner)).columns.flatMap((column) => column.tasks.map((card) => [card.id, card])),
        );
        expect(cards.get(overdue.id)?.isOverdue).toBe(true);
        for (const task of [linked, shared, doneLate, dueToday]) {
            expect(cards.get(task.id)?.isOverdue, task.title).toBe(false);
        }
        expect((await readTask(team.owner, overdue.id)).isOverdue).toBe(true);
    });

    test('a filter value that is not valid is refused naming it', async ({ httpAs }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);

        for (const [query, field] of [
            ['priority=NOPE', 'priority'],
            ['assigneeId=not-a-uuid', 'assigneeId'],
            ['linkedEmployeeId=42', 'linkedEmployeeId'],
            ['mine=yes', 'mine'],
            ['isOverdue=1', 'isOverdue'],
        ] as const) {
            expectInvalid(await admin.get(`${TASKS}?${query}`), field, query);
        }
        expect((await admin.get(`${TASKS}?mine=false&isOverdue=true&priority=URGENT`)).status).toBe(200);
    });

    test('My tasks: the caller’s 5 open tasks, nearest due day first and undated last', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const employee = memberOf(team, 0);
        const make = async (dueInDays: number | null): Promise<Task> =>
            createTaskOk(team.owner, {
                dueAt: dueInDays === null ? null : addDays(todayIso(), dueInDays),
                assigneeIds: [employee.userId],
            });
        const undatedFirst = await make(null);
        const inFive = await make(5);
        const inOne = await make(1);
        await make(null);
        const lateDone = await make(-2);
        await placeTaskOk(team.owner, lateDone, { column: 'DONE' });
        const inThree = await make(3);
        const overdue = await make(-1);
        await createTaskOk(team.owner, {
            dueAt: todayIso(),
            assigneeIds: [team.ownerId],
            linkedEmployeeId: employee.employeeId,
        });

        const result = await employee.http.get<{ content: TaskCard[] }>(`${TASKS}/assigned`);

        expect(result.status).toBe(200);
        expect(result.body.content.map((card) => card.id)).toEqual([
            overdue.id,
            inOne.id,
            inThree.id,
            inFive.id,
            undatedFirst.id,
        ]);
        expect(result.body.content[0]?.isOverdue).toBe(true);
    });

    test('profile → Tasks: the tasks linked to the employee, newest first, a page at a time', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [about, other] = [memberOf(team, 0), memberOf(team, 1)];
        const make = async (): Promise<Task> =>
            createTaskOk(team.owner, { assigneeIds: [team.ownerId], linkedEmployeeId: about.employeeId });
        const done = await make();
        await placeTaskOk(team.owner, done, { column: 'DONE' });
        const linked = [done, await make(), await make()];
        await createTaskOk(team.owner, { assigneeIds: [about.userId], linkedEmployeeId: other.employeeId });
        const path = `/api/v1/employees/${about.employeeId}/tasks`;

        const firstPage = await team.owner.get<{ content: TaskCard[]; totalElements: number }>(`${path}?size=2`);
        const secondPage = await team.owner.get<{ content: TaskCard[]; totalElements: number }>(
            `${path}?size=2&page=1`,
        );

        expect(firstPage.status).toBe(200);
        expect(firstPage.body.totalElements).toBe(3);
        expect([...firstPage.body.content, ...secondPage.body.content].map((card) => card.id)).toEqual(
            linked.map((task) => task.id).toReversed(),
        );
        expect((await team.owner.get(`/api/v1/employees/${randomUUID()}/tasks`)).status).toBe(404);
    });

    test('task events stay out of the employee’s Activity tab', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const about = memberOf(team, 0);
        const task = await createTaskOk(team.owner, {
            assigneeIds: [about.userId],
            linkedEmployeeId: about.employeeId,
        });
        await editTask(team.owner, task, { title: `${task.title} edited` });
        await placeTaskOk(team.owner, await readTask(team.owner, task.id), { column: 'REVIEW' });

        const activity = await activityOf(team.owner, about.employeeId, '?size=100');

        expect(activity.content.length).toBeGreaterThan(0);
        expect(activity.content.filter((event) => event.action.startsWith('task.'))).toEqual([]);
        expect((await readTask(team.owner, task.id)).historyCount).toBe(3);
    });

    test('assignee candidates: the company’s admins, owners and active employees, never a leaver', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [active, leaver] = [memberOf(team, 0), memberOf(team, 1)];
        const admin = await addAdministrator(team.owner, newPerson(COMPANY_DOMAIN));
        await terminate(team.owner, leaver.employeeId);

        const result = await team.owner.get<{ content: { id: string }[] }>('/api/v1/task-assignee-candidates');

        expect(result.status).toBe(200);
        const ids = result.body.content.map((person) => person.id);
        expect(ids.toSorted()).toEqual([team.ownerId, admin.id, active.userId].toSorted());
        const searched = await team.owner.get<{ content: { id: string }[] }>(
            `/api/v1/task-assignee-candidates?search=${encodeURIComponent(active.person.lastName)}`,
        );
        expect(searched.body.content.map((person) => person.id)).toEqual([active.userId]);
    });
});
