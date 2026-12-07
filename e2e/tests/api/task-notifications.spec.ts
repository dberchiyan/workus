import { ACCOUNTS } from '../../support/accounts.ts';
import { addAdministrator, COMPANY_DOMAIN, expect, test } from '../../support/company-helpers.ts';
import { addDays, todayIso } from '../../support/dates.ts';
import { execSql, openDbSession, resetRateLimits } from '../../support/db.ts';
import { type HttpClient } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';
import {
    createTaskOk,
    editTask,
    expectInDatabase,
    memberOf,
    newTaskTag,
    newTeam,
    noticesAbout,
    placeTaskOk,
    readTask,
    taskPath,
    type Team,
    tomorrow,
} from '../../support/task-helpers.ts';

const JOB_RUNS = '/api/v1/task-due-reminder-runs';
const UNREAD = '/api/v1/notifications/unread-count';

/** The advisory lock the daily cron and the run endpoint share (`task-notifier.ts`). */
const JOB_LOCK = 'task-due-reminders';

/** More open tasks due tomorrow than one batch of the job reads (500), spread over three batches. */
const BULK_TASKS = 1201;

interface JobRun {
    isSkipped: boolean;
    count: number;
}

/** The types of the recipient's notices about the task, newest first. */
const typesAbout = async (recipient: HttpClient, taskId: string): Promise<string[]> =>
    (await noticesAbout(recipient, taskId)).map((notice) => notice.type);

/** A second admin of the team's company, signed in. */
const secondAdmin = async (
    team: Team,
    httpAs: (account: { email: string; password: string }) => Promise<HttpClient>,
): Promise<{ http: HttpClient; userId: string }> => {
    const person = newPerson(COMPANY_DOMAIN);
    const added = await addAdministrator(team.owner, person);
    return { http: await httpAs({ email: person.email, password: added.temporaryPassword }), userId: added.id };
};

const runJob = async (platform: HttpClient): Promise<JobRun> => {
    const result = await platform.post<JobRun>(JOB_RUNS);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Task notifications', () => {
    test('new assignees hear “assigned to you” once; the admin who gives the task never does, even to themselves', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [first, second] = [memberOf(team, 0), memberOf(team, 1)];
        const dueAt = addDays(todayIso(), 4);
        const task = await createTaskOk(team.owner, {
            title: 'Order the welcome kit',
            dueAt,
            assigneeIds: [team.ownerId, first.userId, second.userId],
        });

        for (const assignee of [first, second]) {
            const notices = await noticesAbout(assignee.http, task.id);
            expect(notices).toHaveLength(1);
            expect(notices[0]).toMatchObject({
                type: 'TASK_ASSIGNED',
                readAt: null,
                actor: { id: team.ownerId },
                subject: { type: 'task', id: task.id },
                request: null,
                task: { title: 'Order the welcome kit', dueAt },
            });
        }
        expect(await noticesAbout(team.owner, task.id)).toEqual([]);
    });

    test('an edit tells only the people it adds, never the admin who edits', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 3);
        const [kept, added, alsoAdded] = [memberOf(team, 0), memberOf(team, 1), memberOf(team, 2)];
        const editor = await secondAdmin(team, httpAs);
        const task = await createTaskOk(team.owner, { assigneeIds: [kept.userId] });

        const renamed = await editTask(editor.http, task, { title: `${task.title} renamed` });
        const regiven = await editTask(editor.http, renamed.body, {
            assigneeIds: [kept.userId, added.userId, editor.userId],
        });
        await editTask(editor.http, regiven.body, { assigneeIds: [team.ownerId, alsoAdded.userId, editor.userId] });

        expect(await typesAbout(kept.http, task.id)).toEqual(['TASK_ASSIGNED']);
        expect(await typesAbout(added.http, task.id)).toEqual(['TASK_ASSIGNED']);
        expect(await typesAbout(alsoAdded.http, task.id)).toEqual(['TASK_ASSIGNED']);
        expect(await typesAbout(editor.http, task.id)).toEqual([]);
        const toOwner = await noticesAbout(team.owner, task.id);
        expect(toOwner.map((notice) => [notice.type, notice.actor?.id])).toEqual([['TASK_ASSIGNED', editor.userId]]);
        expect(toOwner[0]?.task?.title).toBe(`${task.title} renamed`);
    });

    test('a task moved into Review tells its creator once — not on reordering inside Review, not when leaving it', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const other = await createTaskOk(team.owner, { column: 'REVIEW', assigneeIds: [assignee.userId] });
        const task = await createTaskOk(team.owner, { column: 'IN_PROGRESS', assigneeIds: [assignee.userId] });

        const inReview = await placeTaskOk(assignee.http, task, { column: 'REVIEW' });
        const reordered = await placeTaskOk(assignee.http, inReview, { column: 'REVIEW', afterTaskId: other.id });
        await placeTaskOk(assignee.http, reordered, { column: 'IN_PROGRESS' });

        const notices = await noticesAbout(team.owner, task.id);
        expect(notices.map((notice) => [notice.type, notice.actor?.id])).toEqual([['TASK_IN_REVIEW', assignee.userId]]);
        expect(await typesAbout(assignee.http, task.id)).toEqual(['TASK_ASSIGNED']);
        expect((await readTask(team.owner, task.id)).historyCount).toBe(4);
    });

    test('the creator moving their task into Review hears nothing; another admin moving it tells the creator', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const creator = await secondAdmin(team, httpAs);
        const owners = await createTaskOk(team.owner, { assigneeIds: [assignee.userId] });
        const creators = await createTaskOk(creator.http, { assigneeIds: [assignee.userId] });

        await placeTaskOk(team.owner, owners, { column: 'REVIEW' });
        await placeTaskOk(team.owner, creators, { column: 'REVIEW' });

        expect(await noticesAbout(team.owner, owners.id)).toEqual([]);
        const toCreator = await noticesAbout(creator.http, creators.id);
        expect(toCreator.map((notice) => [notice.type, notice.actor?.id])).toEqual([['TASK_IN_REVIEW', team.ownerId]]);
        expect(await typesAbout(assignee.http, owners.id)).toEqual(['TASK_ASSIGNED']);
    });

    test('a notice outlives its task and keeps the title it was sent with', async ({ httpAs, newActiveCompany }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const task = await createTaskOk(team.owner, { title: 'Book the venue', assigneeIds: [assignee.userId] });

        expect((await team.owner.delete(taskPath(task.id))).status).toBe(204);

        const notices = await noticesAbout(assignee.http, task.id);
        expect(notices.map((notice) => notice.task?.title)).toEqual(['Book the venue']);
        expect((await assignee.http.get(taskPath(task.id))).status).toBe(403);
    });

    test('the due-tomorrow job tells each assignee of each open task due tomorrow once; a second run sends nothing', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [first, second] = [memberOf(team, 0), memberOf(team, 1)];
        const platform = await httpAs(ACCOUNTS.platformAdmin);
        const dueTomorrow = await createTaskOk(team.owner, {
            title: 'Send the offer letters',
            dueAt: tomorrow(),
            column: 'UP_NEXT',
            assigneeIds: [first.userId, second.userId],
        });
        const ownersTomorrow = await createTaskOk(team.owner, {
            dueAt: tomorrow(),
            column: 'REVIEW',
            assigneeIds: [team.ownerId, first.userId],
        });
        const doneTomorrow = await createTaskOk(team.owner, { dueAt: tomorrow(), assigneeIds: [first.userId] });
        await placeTaskOk(team.owner, doneTomorrow, { column: 'DONE' });
        const later = await createTaskOk(team.owner, { dueAt: addDays(todayIso(), 2), assigneeIds: [first.userId] });
        const today = await createTaskOk(team.owner, { dueAt: todayIso(), assigneeIds: [second.userId] });

        const firstRun = await runJob(platform);
        const secondRun = await runJob(platform);

        expect(firstRun.isSkipped).toBe(false);
        expect(firstRun.count).toBeGreaterThanOrEqual(4);
        expect(secondRun).toEqual({ isSkipped: false, count: 0 });
        for (const recipient of [first, second]) {
            const [notice] = (await noticesAbout(recipient.http, dueTomorrow.id)).filter(
                (item) => item.type === 'TASK_DUE_TOMORROW',
            );
            expect(notice).toMatchObject({
                actor: null,
                subject: { type: 'task', id: dueTomorrow.id },
                task: { title: 'Send the offer letters', dueAt: tomorrow() },
            });
            expect(await typesAbout(recipient.http, dueTomorrow.id)).toEqual(['TASK_DUE_TOMORROW', 'TASK_ASSIGNED']);
        }
        expect(await typesAbout(team.owner, ownersTomorrow.id)).toEqual(['TASK_DUE_TOMORROW']);
        expect(await typesAbout(first.http, ownersTomorrow.id)).toEqual(['TASK_DUE_TOMORROW', 'TASK_ASSIGNED']);
        for (const [recipient, task] of [
            [first, doneTomorrow],
            [first, later],
            [second, today],
        ] as const) {
            expect(await typesAbout(recipient.http, task.id), task.title).toEqual(['TASK_ASSIGNED']);
        }
    });

    /**
     * 1201 open tasks due tomorrow — more than one batch of the job, and more than any one run could once take — are
     * written straight into the database (creating them through the API would take minutes); they get the newest
     * ids, so they are the last the job reaches.
     */
    test('the due-tomorrow job with more than 500 tasks due reaches every assignee of every task; a second run sends nothing', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 2);
        const [first, second] = [memberOf(team, 0), memberOf(team, 1)];
        const platform = await httpAs(ACCOUNTS.platformAdmin);
        const organisationId = team.company.id;
        const tag = `Bulk ${newTaskTag()}`;
        execSql(
            `INSERT INTO tasks (organisation_id, title, priority, board_column, rank, due_at, updated_at, created_by) ` +
                `SELECT '${organisationId}', '${tag} ' || i, 'MEDIUM', 'UP_NEXT', 'n' || lpad(i::text, 6, '0') || 'n', ` +
                `DATE '${tomorrow()}', now(), '${team.ownerId}' FROM generate_series(1, ${BULK_TASKS}) AS i;` +
                `INSERT INTO task_assignees (organisation_id, task_id, user_id) ` +
                `SELECT organisation_id, id, '${first.userId}' FROM tasks WHERE title LIKE '${tag} %';` +
                `INSERT INTO task_assignees (organisation_id, task_id, user_id) ` +
                `SELECT organisation_id, id, '${second.userId}' FROM tasks ` +
                `WHERE title LIKE '${tag} %' AND split_part(title, ' ', 3)::int % 3 = 0;`,
        );
        const pairs = `FROM task_assignees a JOIN tasks t ON t.id = a.task_id WHERE t.title LIKE '${tag} %'`;
        const noticesOf = (type: string): string =>
            `SELECT count(*) FROM notifications n WHERE n.type = '${type}' AND n.subject_id = a.task_id ` +
            `AND n.recipient_user_id = a.user_id`;

        const firstRun = await runJob(platform);
        const secondRun = await runJob(platform);

        expect(firstRun.isSkipped).toBe(false);
        expect(firstRun.count).toBeGreaterThanOrEqual(BULK_TASKS + Math.floor(BULK_TASKS / 3));
        expect(secondRun).toEqual({ isSkipped: false, count: 0 });
        expectInDatabase(`(SELECT count(*) ${pairs}) = ${BULK_TASKS + Math.floor(BULK_TASKS / 3)}`);
        expectInDatabase(`NOT EXISTS (SELECT 1 ${pairs} AND (${noticesOf('TASK_DUE_TOMORROW')}) <> 1)`);
        for (const [member, expected] of [
            [first, BULK_TASKS],
            [second, Math.floor(BULK_TASKS / 3)],
        ] as const) {
            expect((await member.http.get<{ count: number }>(UNREAD)).body.count).toBe(expected);
        }
    });

    test('a run while another holds the job’s lock is skipped and sends nothing', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const team = await newTeam(newActiveCompany, httpAs, 1);
        const assignee = memberOf(team, 0);
        const platform = await httpAs(ACCOUNTS.platformAdmin);
        const task = await createTaskOk(team.owner, { dueAt: tomorrow(), assigneeIds: [assignee.userId] });
        const session = await openDbSession();
        await session.query('SELECT pg_advisory_lock(hashtext($1))', [JOB_LOCK]);

        const skipped = await runJob(platform);
        await session.query('SELECT pg_advisory_unlock(hashtext($1))', [JOB_LOCK]);
        await session.close();

        expect(skipped).toEqual({ isSkipped: true, count: 0 });
        expect(await typesAbout(assignee.http, task.id)).toEqual(['TASK_ASSIGNED']);
        expect((await runJob(platform)).isSkipped).toBe(false);
        expect(await typesAbout(assignee.http, task.id)).toEqual(['TASK_DUE_TOMORROW', 'TASK_ASSIGNED']);
    });
});
