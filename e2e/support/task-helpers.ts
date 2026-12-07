import { randomInt } from 'node:crypto';

import { expect } from '@playwright/test';

import { type Account } from './accounts.ts';
import { COMPANY_DOMAIN, hireEmployee, type RegisteredCompany } from './company-helpers.ts';
import { addDays, todayIso } from './dates.ts';
import { execSql, openDbSession } from './db.ts';
import { me } from './employee-helpers.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { newPerson, type Person } from './people.ts';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const TAG_LENGTH = 8;
const NOTIFICATION_PAGE_SIZE = 100;

export const TASKS = '/api/v1/tasks';
export const TASK_COLUMNS = ['BACKLOG', 'UP_NEXT', 'IN_PROGRESS', 'REVIEW', 'DONE'] as const;
export type TaskColumn = (typeof TASK_COLUMNS)[number];
export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

/** The board's column names as the app writes them. */
export const COLUMN_NAMES: Readonly<Record<TaskColumn, string>> = {
    BACKLOG: 'Backlog',
    UP_NEXT: 'Up next',
    IN_PROGRESS: 'In progress',
    REVIEW: 'Review',
    DONE: 'Done',
};

export interface TaskPerson {
    id: string;
    firstName: string;
    lastName: string;
}

export interface TaskCard {
    id: string;
    title: string;
    priority: TaskPriority;
    dueAt: string | null;
    isOverdue: boolean;
    column: TaskColumn;
    assignees: TaskPerson[];
    linkedEmployee: TaskPerson | null;
    commentCount: number;
    version: number;
}

export interface TaskComment {
    id: string;
    body: string;
    createdAt: string;
    editedAt: string | null;
    author: TaskPerson;
}

export interface TaskChange {
    field: string;
    from: Record<string, unknown> | null;
    to: Record<string, unknown> | null;
}

export interface TaskHistoryEntry {
    id: string;
    action: string;
    occurredAt: string;
    actor: TaskPerson | null;
    changes: TaskChange[];
}

export interface Task extends TaskCard {
    description: unknown;
    createdAt: string;
    creator: TaskPerson;
    comments: TaskComment[];
    history: TaskHistoryEntry[];
    historyCount: number;
}

export interface BoardColumn {
    column: TaskColumn;
    totalElements: number;
    tasks: TaskCard[];
}

export interface TaskBoard {
    columns: BoardColumn[];
}

export interface TaskNotification {
    id: string;
    type: string;
    readAt: string | null;
    actor: TaskPerson | null;
    subject: { type: string; id: string };
    request: unknown;
    task: { title: string; dueAt: string | null } | null;
}

export interface TaskInput {
    title?: string;
    column?: TaskColumn;
    priority?: TaskPriority;
    description?: unknown;
    dueAt?: string | null;
    assigneeIds: string[];
    linkedEmployeeId?: string | null;
}

/** Where a card goes: its column and the neighbours it lands between (null = that end of the column). */
export interface Placement {
    column: TaskColumn;
    afterTaskId?: string | null;
    beforeTaskId?: string | null;
}

/** A hired person a task can be given to or be about: their employee record, their account and a signed-in client. */
export interface Member {
    employeeId: string;
    userId: string;
    person: Person;
    account: Account;
    http: HttpClient;
}

/** Hires a fresh person into the admin's company and signs them in with their one-time password. */
export const hireMember = async (admin: HttpClient, httpAs: HttpAs, domain: string): Promise<Member> => {
    const person = newPerson(domain);
    const hired = await hireEmployee(admin, person);
    expect(hired.status, JSON.stringify(hired.body)).toBe(200);
    const account = { name: person.fullName, email: person.email, password: hired.body.temporaryPassword ?? '' };
    const http = await httpAs(account);
    const me = await http.get<{ id: string }>('/api/v1/auth/me');
    return { employeeId: hired.body.id, userId: me.body.id, person, account, http };
};

type HttpAs = (account: Pick<Account, 'email' | 'password'>) => Promise<HttpClient>;

/** A company of its own for a test that needs a clean board: the owner's session and freshly hired employees. */
export interface Team {
    company: RegisteredCompany;
    owner: HttpClient;
    ownerId: string;
    members: Member[];
}

/** A new approved company with its owner and `size` freshly hired, signed-in employees. */
export const newTeam = async (
    newActiveCompany: () => Promise<RegisteredCompany>,
    httpAs: HttpAs,
    size: number,
): Promise<Team> => {
    const company = await newActiveCompany();
    const members: Member[] = [];
    for (let index = 0; index < size; index += 1) {
        members.push(await hireMember(company.client, httpAs, COMPANY_DOMAIN));
    }
    return { company, owner: company.client, ownerId: (await me(company.client)).id, members };
};

export const memberOf = (team: Team, index: number): Member => {
    const member = team.members[index];
    if (!member) {
        throw new Error(`Setup: the team has no member ${index}`);
    }
    return member;
};

/** A short letters-only tag, so the tasks of one test are told apart from every other test's. */
export const newTaskTag = (): string =>
    Array.from({ length: TAG_LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** A one-paragraph TipTap document, the shape the description editor saves. */
export const richText = (text: string): unknown => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export const taskPath = (taskId: string): string => `${TASKS}/${taskId}`;

export const yesterday = (): string => addDays(todayIso(), -1);

export const tomorrow = (): string => addDays(todayIso(), 1);

/** Posts a new task with sensible defaults (Backlog, Medium); every POST carries an Idempotency-Key. */
export const createTask = async (
    client: HttpClient,
    input: TaskInput,
    idempotencyKey: string | true = true,
): Promise<HttpResult<Task>> =>
    client.post<Task>(
        TASKS,
        { title: `Task ${newTaskTag()}`, column: 'BACKLOG', priority: 'MEDIUM', ...input },
        {
            idempotencyKey,
        },
    );

/** Creates a task and fails the arrangement with the answer when it is refused. */
export const createTaskOk = async (client: HttpClient, input: TaskInput): Promise<Task> => {
    const result = await createTask(client, input);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

export const readTask = async (client: HttpClient, taskId: string): Promise<Task> => {
    const result = await client.get<Task>(taskPath(taskId));
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

/** The edit body that keeps the task as it is — a test changes only what it is about. */
export const editBodyOf = (task: Task, changes: Partial<TaskInput> = {}): Record<string, unknown> => ({
    title: task.title,
    priority: task.priority,
    description: task.description,
    dueAt: task.dueAt,
    assigneeIds: task.assignees.map((person) => person.id),
    linkedEmployeeId: task.linkedEmployee?.id ?? null,
    version: task.version,
    ...changes,
});

export const editTask = async (
    client: HttpClient,
    task: Task,
    changes: Partial<TaskInput> = {},
): Promise<HttpResult<Task>> => client.put<Task>(taskPath(task.id), editBodyOf(task, changes));

/** Moves the card; `version` is the one the caller last read. */
export const placeTask = async (
    client: HttpClient,
    task: { id: string; version: number },
    placement: Placement,
): Promise<HttpResult<TaskCard>> =>
    client.put<TaskCard>(`${taskPath(task.id)}/placement`, {
        column: placement.column,
        afterTaskId: placement.afterTaskId ?? null,
        beforeTaskId: placement.beforeTaskId ?? null,
        version: task.version,
    });

/** Moves the card and fails when the move is refused; answers the card with its new version. */
export const placeTaskOk = async (
    client: HttpClient,
    task: { id: string; version: number },
    placement: Placement,
): Promise<TaskCard> => {
    const result = await placeTask(client, task, placement);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

export const boardOf = async (client: HttpClient, query = ''): Promise<TaskBoard> => {
    const result = await client.get<TaskBoard>(`${TASKS}${query}`);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

export const columnOf = (board: TaskBoard, column: TaskColumn): BoardColumn => {
    const found = board.columns.find((candidate) => candidate.column === column);
    if (!found) {
        throw new Error(`The board has no ${column} column`);
    }
    return found;
};

/** The ids of a column's cards, top first. */
export const idsIn = (board: TaskBoard, column: TaskColumn): string[] =>
    columnOf(board, column).tasks.map((task) => task.id);

/** Every card id on the board, any column. */
export const allIds = (board: TaskBoard): string[] => board.columns.flatMap((column) => column.tasks.map((t) => t.id));

/** The ids of a column's cards that are among `ids`, top first — the order of one test's own cards. */
export const orderOf = (board: TaskBoard, column: TaskColumn, ids: readonly string[]): string[] =>
    idsIn(board, column).filter((id) => ids.includes(id));

/** The recipient's notifications about one task, newest first. */
export const noticesAbout = async (recipient: HttpClient, taskId: string): Promise<TaskNotification[]> => {
    const result = await recipient.get<{ content: TaskNotification[] }>(
        `/api/v1/notifications?size=${NOTIFICATION_PAGE_SIZE}`,
    );
    expect(result.status).toBe(200);
    return result.body.content.filter((notice) => notice.subject.id === taskId);
};

/**
 * Fails unless the audit log holds exactly `count` events of the action for the task. Used where no answer shows the
 * history any more (a deleted task); the SQL raises when the count differs.
 */
export const expectTaskEvents = (taskId: string, action: string, count: number): void => {
    expect(() => {
        execSql(
            `DO $$ BEGIN IF (SELECT count(*) FROM audit_events WHERE target_type = 'task' AND target_id = '${taskId}' ` +
                `AND action = '${action}') <> ${count} THEN RAISE EXCEPTION 'expected ${count} ${action} events'; ` +
                `END IF; END $$;`,
        );
    }, `${count} ${action} event(s) for ${taskId}`).not.toThrow();
};

/** Fails unless the SQL condition about the run's data holds (what no answer shows, E2E-2). */
export const expectInDatabase = (condition: string): void => {
    expect(() => {
        execSql(`DO $$ BEGIN IF NOT (${condition}) THEN RAISE EXCEPTION 'does not hold'; END IF; END $$;`);
    }, condition).not.toThrow();
};

/**
 * Runs `requests` while another connection holds the row locks `lockSql` takes, and lets them go only once
 * `waiters` requests wait on a lock — so each request has read what it reads before any of them writes, and a race
 * between them plays out on every run. Inside the lock's transaction PostgreSQL keeps the first view of
 * `pg_stat_activity` it gave, so each look clears that snapshot first.
 */
export const raceBehindLock = async <T>(
    lockSql: string,
    params: unknown[],
    waiters: number,
    requests: () => Promise<T>[],
): Promise<T[]> => {
    const session = await openDbSession();
    await session.query('BEGIN');
    await session.query(lockSql, params);
    const running = Promise.all(requests());
    const waiting = async (): Promise<number> => {
        await session.query('SELECT pg_stat_clear_snapshot()');
        const [row] = await session.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        return row?.count ?? 0;
    };
    await expect.poll(waiting).toBe(waiters);
    await session.query('COMMIT');
    await session.close();
    return running;
};

/**
 * Runs `moves` while another connection holds the row locks of the moved tasks, and lets them go only once every
 * move waits on its lock — so each move has read its neighbours before any of them writes: two moves into one gap
 * really race, on every run.
 */
export const raceMoves = async <T>(taskIds: string[], moves: () => Promise<T>[]): Promise<T[]> =>
    raceBehindLock('SELECT id FROM tasks WHERE id = ANY($1::uuid[]) FOR UPDATE', [taskIds], taskIds.length, moves);
