import { randomUUID } from 'node:crypto';

import { type APIRequest } from '@playwright/test';

import { API_URL } from '../config/stack.ts';
import { type Account, SEED_PASSWORD } from './accounts.ts';
import { addDays, todayIso } from './dates.ts';
import { type HttpClient, type HttpResult } from './http.ts';

/** Who a route admits, as its `@Authorize(can.*)` policy says (`backend/src/common/security/policies.ts`). */
export const ACCESS = {
    PUBLIC: 'public',
    ACCOUNT: 'account',
    OWN_SESSION: 'own-session',
    MEMBER: 'member',
    OWN: 'own',
    AUTHOR: 'author',
    ADMIN: 'admin',
    RESPONSIBLE: 'responsible',
    OWNER: 'owner',
    PLATFORM: 'platform',
    TASK_READER: 'task-reader',
    TASK_ASSIGNEE: 'task-assignee',
    TASK_AUTHOR: 'task-author',
} as const;

export type Access = (typeof ACCESS)[keyof typeof ACCESS];

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export type PathParam =
    | 'employeeId'
    | 'reviewId'
    | 'requestId'
    | 'commentId'
    | 'notificationId'
    | 'sessionId'
    | 'holidayId'
    | 'departmentId'
    | 'positionId'
    | 'userId'
    | 'organisationId'
    | 'taskId'
    | 'taskCommentId';

export type PathIds = Readonly<Record<PathParam, string>>;

export interface Route {
    method: Method;
    path: string;
    access: Access;
    body?: unknown;
    /** The id each `{param}` takes when it is not the id of the same name (a task's `{commentId}`). */
    ids?: Readonly<Record<string, PathParam>>;
}

const TODAY = todayIso();
const NEXT_WEEK = addDays(TODAY, 7);
const NEXT_YEAR_DAY = addDays(TODAY, 365);
const PERSON = { firstName: 'Mallory', lastName: 'Intruder', email: `mallory.${randomUUID().slice(0, 8)}@osdb.io` };
const REVIEW = { title: 'Mallory review', reviewedAt: TODAY, status: 'SCHEDULED', responsibleUserIds: [] };
const HOLIDAY = { heldAt: NEXT_YEAR_DAY, name: 'Mallory day', isRecurring: false };
const EMPLOYEE = { ...PERSON, positionId: randomUUID(), startsAt: TODAY, version: 0 };
const TASK = { title: 'Mallory task', priority: 'LOW', assigneeIds: [randomUUID()] };
const TASK_COMMENT_IDS = { commentId: 'taskCommentId' } as const;

/**
 * Every operation of the API with the access its policy grants. Mutating routes carry a valid-looking body, so a
 * refusal comes from the policy and not from validation.
 */
export const ROUTES: readonly Route[] = [
    { method: 'GET', path: '/health/live', access: ACCESS.PUBLIC },
    { method: 'GET', path: '/health/ready', access: ACCESS.PUBLIC },
    { method: 'POST', path: '/api/v1/auth/login', access: ACCESS.PUBLIC },
    { method: 'POST', path: '/api/v1/registrations', access: ACCESS.PUBLIC },
    { method: 'GET', path: '/api/v1/billing/info', access: ACCESS.PUBLIC },
    { method: 'POST', path: '/api/v1/webhooks/stripe', access: ACCESS.PUBLIC },

    { method: 'POST', path: '/api/v1/auth/logout', access: ACCESS.ACCOUNT },
    { method: 'GET', path: '/api/v1/auth/me', access: ACCESS.ACCOUNT },
    {
        method: 'PUT',
        path: '/api/v1/auth/password',
        access: ACCESS.ACCOUNT,
        body: { currentPassword: SEED_PASSWORD, newPassword: 'Mallory-Was-Here-42!' },
    },
    { method: 'GET', path: '/api/v1/auth/sessions', access: ACCESS.ACCOUNT },
    { method: 'DELETE', path: '/api/v1/auth/sessions', access: ACCESS.ACCOUNT },
    { method: 'GET', path: '/api/v1/auth/security-log', access: ACCESS.ACCOUNT },
    { method: 'DELETE', path: '/api/v1/auth/sessions/{sessionId}', access: ACCESS.OWN_SESSION },

    { method: 'GET', path: '/api/v1/notifications', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/notifications/unread-count', access: ACCESS.MEMBER },
    { method: 'PUT', path: '/api/v1/notifications/read', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/organisation', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/time-off/balances', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/time-off/requests', access: ACCESS.MEMBER },
    {
        method: 'POST',
        path: '/api/v1/time-off/requests',
        access: ACCESS.MEMBER,
        body: { type: 'DAY_OFF', startsAt: NEXT_WEEK, endsAt: NEXT_WEEK },
    },
    { method: 'GET', path: '/api/v1/time-off/calendar', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/holidays', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/tasks', access: ACCESS.MEMBER },
    { method: 'GET', path: '/api/v1/tasks/assigned', access: ACCESS.MEMBER },

    { method: 'GET', path: '/api/v1/tasks/{taskId}', access: ACCESS.TASK_READER },
    {
        method: 'PUT',
        path: '/api/v1/tasks/{taskId}/placement',
        access: ACCESS.TASK_ASSIGNEE,
        body: { column: 'BACKLOG', afterTaskId: null, beforeTaskId: null, version: 0 },
    },
    {
        method: 'POST',
        path: '/api/v1/tasks/{taskId}/comments',
        access: ACCESS.TASK_ASSIGNEE,
        body: { body: 'Mallory was here' },
    },
    {
        method: 'PUT',
        path: '/api/v1/tasks/{taskId}/comments/{commentId}',
        access: ACCESS.TASK_AUTHOR,
        body: { body: 'Mallory was here' },
        ids: TASK_COMMENT_IDS,
    },
    {
        method: 'DELETE',
        path: '/api/v1/tasks/{taskId}/comments/{commentId}',
        access: ACCESS.TASK_AUTHOR,
        ids: TASK_COMMENT_IDS,
    },

    { method: 'PUT', path: '/api/v1/notifications/{notificationId}/read', access: ACCESS.OWN },
    { method: 'POST', path: '/api/v1/time-off/requests/{requestId}/cancel', access: ACCESS.OWN },
    {
        method: 'POST',
        path: '/api/v1/time-off/requests/{requestId}/comments',
        access: ACCESS.OWN,
        body: { body: 'Mallory was here' },
    },
    {
        method: 'PUT',
        path: '/api/v1/time-off-requests/{requestId}/comments/{commentId}',
        access: ACCESS.AUTHOR,
        body: { body: 'Mallory was here' },
    },
    { method: 'DELETE', path: '/api/v1/time-off-requests/{requestId}/comments/{commentId}', access: ACCESS.AUTHOR },

    {
        method: 'PUT',
        path: '/api/v1/auth/profile',
        access: ACCESS.ADMIN,
        body: { firstName: PERSON.firstName, lastName: PERSON.lastName },
    },
    { method: 'GET', path: '/api/v1/employees', access: ACCESS.ADMIN },
    {
        method: 'POST',
        path: '/api/v1/employees',
        access: ACCESS.ADMIN,
        body: { ...PERSON, positionId: randomUUID(), startsAt: TODAY, startingSalary: '4200' },
    },
    { method: 'GET', path: '/api/v1/employees/summary', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}', access: ACCESS.ADMIN },
    { method: 'PUT', path: '/api/v1/employees/{employeeId}', access: ACCESS.ADMIN, body: EMPLOYEE },
    {
        method: 'PUT',
        path: '/api/v1/employees/{employeeId}/responsibles',
        access: ACCESS.ADMIN,
        body: { responsibleUserIds: [], version: 0 },
    },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/activity', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/activity/export', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/security-log', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/security-log/export', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/time-off/balances', access: ACCESS.ADMIN },
    {
        method: 'PUT',
        path: '/api/v1/employees/{employeeId}/termination',
        access: ACCESS.ADMIN,
        body: { terminatedAt: TODAY, reason: 'DISMISSAL', version: 0 },
    },
    {
        method: 'DELETE',
        path: '/api/v1/employees/{employeeId}/termination',
        access: ACCESS.ADMIN,
        body: { version: 0 },
    },
    { method: 'POST', path: '/api/v1/employees/{employeeId}/password-reset', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/reviews', access: ACCESS.ADMIN },
    { method: 'POST', path: '/api/v1/employees/{employeeId}/reviews', access: ACCESS.ADMIN, body: REVIEW },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/reviews/{reviewId}', access: ACCESS.ADMIN },
    {
        method: 'PUT',
        path: '/api/v1/employees/{employeeId}/reviews/{reviewId}',
        access: ACCESS.ADMIN,
        body: { ...REVIEW, version: 0 },
    },
    { method: 'DELETE', path: '/api/v1/employees/{employeeId}/reviews/{reviewId}', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/position-categories', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/positions', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/responsible-candidates', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/structure', access: ACCESS.ADMIN },
    {
        method: 'POST',
        path: '/api/v1/structure/departments',
        access: ACCESS.ADMIN,
        body: { name: 'Mallory department' },
    },
    {
        method: 'PUT',
        path: '/api/v1/structure/departments/{departmentId}',
        access: ACCESS.ADMIN,
        body: { name: 'Mallory department', version: 0 },
    },
    { method: 'DELETE', path: '/api/v1/structure/departments/{departmentId}', access: ACCESS.ADMIN },
    {
        method: 'POST',
        path: '/api/v1/structure/departments/{departmentId}/positions',
        access: ACCESS.ADMIN,
        body: { title: 'Mallory position' },
    },
    { method: 'GET', path: '/api/v1/structure/positions/{positionId}/employees', access: ACCESS.ADMIN },
    {
        method: 'PUT',
        path: '/api/v1/structure/positions/{positionId}',
        access: ACCESS.ADMIN,
        body: { title: 'Mallory position', version: 0 },
    },
    { method: 'DELETE', path: '/api/v1/structure/positions/{positionId}', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/organisation/administrators', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/time-off-requests', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/time-off-requests/{requestId}', access: ACCESS.ADMIN },
    {
        method: 'PUT',
        path: '/api/v1/time-off-requests/{requestId}/responsibles',
        access: ACCESS.ADMIN,
        body: { responsibleUserIds: [randomUUID()] },
    },
    {
        method: 'POST',
        path: '/api/v1/time-off-requests/{requestId}/comments',
        access: ACCESS.ADMIN,
        body: { body: 'Mallory was here' },
    },
    { method: 'POST', path: '/api/v1/holidays', access: ACCESS.ADMIN, body: HOLIDAY },
    { method: 'PUT', path: '/api/v1/holidays/{holidayId}', access: ACCESS.ADMIN, body: { ...HOLIDAY, version: 0 } },
    { method: 'DELETE', path: '/api/v1/holidays/{holidayId}', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/dashboard/admin', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/dashboard/admin/requests', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/dashboard/admin/reviews', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/dashboard/admin/birthdays', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/insights', access: ACCESS.ADMIN },
    {
        method: 'POST',
        path: '/api/v1/tasks',
        access: ACCESS.ADMIN,
        body: { ...TASK, column: 'BACKLOG' },
    },
    { method: 'PUT', path: '/api/v1/tasks/{taskId}', access: ACCESS.ADMIN, body: { ...TASK, version: 0 } },
    { method: 'DELETE', path: '/api/v1/tasks/{taskId}', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/employees/{employeeId}/tasks', access: ACCESS.ADMIN },
    { method: 'GET', path: '/api/v1/task-assignee-candidates', access: ACCESS.ADMIN },

    { method: 'POST', path: '/api/v1/time-off-requests/{requestId}/approval', access: ACCESS.RESPONSIBLE },
    {
        method: 'POST',
        path: '/api/v1/time-off-requests/{requestId}/rejection',
        access: ACCESS.RESPONSIBLE,
        body: { comment: 'Mallory says no' },
    },
    { method: 'POST', path: '/api/v1/time-off-requests/{requestId}/cancellation', access: ACCESS.RESPONSIBLE },

    { method: 'PUT', path: '/api/v1/organisation', access: ACCESS.OWNER, body: { name: 'Mallory Inc', version: 0 } },
    { method: 'POST', path: '/api/v1/organisation/administrators', access: ACCESS.OWNER, body: PERSON },
    {
        method: 'PUT',
        path: '/api/v1/organisation/administrators/{userId}/role',
        access: ACCESS.OWNER,
        body: { role: 'OWNER', version: 0 },
    },
    { method: 'GET', path: '/api/v1/billing', access: ACCESS.OWNER },
    { method: 'POST', path: '/api/v1/billing/checkout-sessions', access: ACCESS.OWNER, body: { plan: 'BUSINESS' } },
    { method: 'PUT', path: '/api/v1/billing/plan', access: ACCESS.OWNER, body: { plan: 'STARTER' } },
    { method: 'POST', path: '/api/v1/billing/portal-sessions', access: ACCESS.OWNER },
    { method: 'POST', path: '/api/v1/billing/sync', access: ACCESS.OWNER },

    { method: 'GET', path: '/api/v1/platform/organisations', access: ACCESS.PLATFORM },
    { method: 'GET', path: '/api/v1/platform/organisations/counts', access: ACCESS.PLATFORM },
    { method: 'GET', path: '/api/v1/platform/organisations/{organisationId}', access: ACCESS.PLATFORM },
    { method: 'GET', path: '/api/v1/platform/organisations/{organisationId}/users', access: ACCESS.PLATFORM },
    { method: 'POST', path: '/api/v1/platform/organisations/{organisationId}/approval', access: ACCESS.PLATFORM },
    {
        method: 'POST',
        path: '/api/v1/platform/organisations/{organisationId}/rejection',
        access: ACCESS.PLATFORM,
        body: { reason: 'Mallory says no' },
    },
    { method: 'POST', path: '/api/v1/task-due-reminder-runs', access: ACCESS.PLATFORM },
];

/**
 * Task routes with an id: admins and owners reach any task of their company (another company's id answers 404, like an
 * unknown one); an employee reaches only the tasks given to them (to read: also linked to them), else 403.
 */
export const TASK_ACCESS: readonly Access[] = [ACCESS.TASK_READER, ACCESS.TASK_ASSIGNEE, ACCESS.TASK_AUTHOR];

/** Routes of a company's members: everything but the public, own-account and platform routes. */
export const TENANT_ACCESS: readonly Access[] = [
    ACCESS.MEMBER,
    ACCESS.OWN,
    ACCESS.AUTHOR,
    ACCESS.ADMIN,
    ACCESS.RESPONSIBLE,
    ACCESS.OWNER,
    ...TASK_ACCESS,
];

/** Ownership routes: the caller must be the owner of the row, so another user — or another company — gets 403. */
export const OWNERSHIP_ACCESS: readonly Access[] = [ACCESS.OWN, ACCESS.AUTHOR, ACCESS.RESPONSIBLE, ACCESS.OWN_SESSION];

/** Admin routes with an id: an id outside the caller's company answers 404, exactly like an unknown id. */
export const ADMIN_ACCESS: readonly Access[] = [ACCESS.ADMIN, ACCESS.OWNER];

/** Seeded admins outside `ACCOUNTS`, for a second admin of each company (same public seed password). */
export const EXTRA_ACCOUNTS = {
    vortexAdmin: { name: 'Sofia Marin', email: 'sofia.marin@vortex.io', password: SEED_PASSWORD },
} as const satisfies Record<string, Account>;

const PATH_PARAM = /\{(\w+)\}/g;

export const routeName = (route: Route): string => `${route.method} ${route.path}`;

export const routesWith = (accesses: readonly Access[]): Route[] =>
    ROUTES.filter((route) => accesses.includes(route.access));

/** The path parameters of a route, in path order. */
export const pathParams = (route: Route): string[] =>
    [...route.path.matchAll(PATH_PARAM)].map((match) => match[1] ?? '');

export const hasPathId = (route: Route): boolean => pathParams(route).length > 0;

const isPathParam = (name: string, ids: PathIds): name is PathParam => name in ids;

/** The route's path with every `{param}` replaced from `ids`; `override` replaces single parameters. */
export const fillPath = (route: Route, ids: PathIds, override: Readonly<Record<string, string>> = {}): string =>
    route.path.replace(PATH_PARAM, (_match, name: string) => {
        const key = route.ids?.[name] ?? name;
        const value = override[name] ?? (isPathParam(key, ids) ? ids[key] : undefined);
        if (value === undefined) {
            throw new Error(`No id for {${name}} in ${routeName(route)}`);
        }
        return value;
    });

/** Ids nobody has: every parameter is a fresh UUID. */
export const unknownIds = (): PathIds => ({
    employeeId: randomUUID(),
    reviewId: randomUUID(),
    requestId: randomUUID(),
    commentId: randomUUID(),
    notificationId: randomUUID(),
    sessionId: randomUUID(),
    holidayId: randomUUID(),
    departmentId: randomUUID(),
    positionId: randomUUID(),
    userId: randomUUID(),
    organisationId: randomUUID(),
    taskId: randomUUID(),
    taskCommentId: randomUUID(),
});

/** Calls the route on the given path the way the app would: POSTs carry a fresh `Idempotency-Key`. */
export const callRoute = async (client: HttpClient, route: Route, path: string): Promise<HttpResult> => {
    switch (route.method) {
        case 'GET':
            return client.get(path);
        case 'POST':
            return client.post(path, route.body, { idempotencyKey: true });
        case 'PUT':
            return client.put(path, route.body);
        case 'DELETE':
            return client.delete(path, route.body);
    }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The error code of an error answer (`{ error: 'NOT_FOUND', … }`), or undefined for any other body. */
export const errorCode = (result: HttpResult): unknown => (isRecord(result.body) ? result.body.error : undefined);

/** Status and error code — what two answers must share to be indistinguishable. */
export const outcome = (result: HttpResult): { status: number; error: unknown } => ({
    status: result.status,
    error: errorCode(result),
});

/** Every `METHOD /path` the running backend documents (its OpenAPI, served at `/docs-json` outside production). */
export const servedOperations = async (request: APIRequest): Promise<string[]> => {
    const context = await request.newContext({ baseURL: API_URL });
    const response = await context.get('/docs-json');
    const document: unknown = await response.json();
    await context.dispose();
    const paths = isRecord(document) && isRecord(document.paths) ? document.paths : {};
    return Object.entries(paths).flatMap(([path, operations]) =>
        Object.keys(isRecord(operations) ? operations : {})
            .filter((method) => ['get', 'post', 'put', 'delete', 'patch'].includes(method))
            .map((method) => `${method.toUpperCase()} ${path}`),
    );
};

/** The first item of a `{ content: [...] }` page, failing the setup with a clear message when it is empty. */
export const firstOf = <T>(result: HttpResult<{ content: T[] }>, what: string): T => {
    const item = result.body.content[0];
    if (result.status !== 200 || item === undefined) {
        throw new Error(`No ${what}: ${result.status} ${JSON.stringify(result.body)}`);
    }
    return item;
};

/** A value the setup needs, failing with a clear message when the arranged data does not have it. */
export const required = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) {
        throw new Error(`Setup: no ${what}`);
    }
    return value;
};

interface Identified {
    id: string;
}

interface CommentedRequest extends Identified {
    comments: Identified[];
}

interface Structure {
    departments: (Identified & { positions: Identified[] })[];
}

interface Administrator extends Identified {
    role: string;
}

interface Board {
    columns: { tasks: (Identified & { commentCount: number })[] }[];
}

/**
 * A task of the company with a comment on it: the first one that has comments, else the first task, which the admin
 * then comments on (the seed writes no task comments).
 */
const commentedTask = async (admin: HttpClient): Promise<{ taskId: string; taskCommentId: string }> => {
    const board = await admin.get<Board>('/api/v1/tasks');
    const tasks = board.body.columns.flatMap((column) => column.tasks);
    const task = required(tasks.find((item) => item.commentCount > 0) ?? tasks[0], 'task');
    const detail = await admin.get<{ comments: Identified[] }>(`/api/v1/tasks/${task.id}`);
    const existing = detail.body.comments[0];
    if (existing) {
        return { taskId: task.id, taskCommentId: existing.id };
    }
    const posted = await admin.post<Identified>(
        `/api/v1/tasks/${task.id}/comments`,
        { body: 'Checked with the team — on track.' },
        { idempotencyKey: true },
    );
    if (posted.status !== 200) {
        throw new Error(`Setup: commenting on a task answered ${posted.status}: ${JSON.stringify(posted.body)}`);
    }
    return { taskId: task.id, taskCommentId: posted.body.id };
};

const CURRENT_YEAR = TODAY.slice(0, 4);

/**
 * Real ids of one company, read through its owner (admin routes) and an admin (who has seeded notifications). A
 * Starter company cannot read reviews, so its review id is an unknown one — the employee in the chain still is real.
 * The task comment is written by the admin when the company has none yet.
 */
export const readCompanyIds = async (owner: HttpClient, admin: HttpClient): Promise<PathIds> => {
    const [me, employees, requests, notifications, sessions, holidays, structure, administrators] = await Promise.all([
        owner.get<{ organisation: Identified }>('/api/v1/auth/me'),
        owner.get<{ content: Identified[] }>('/api/v1/employees?size=1'),
        owner.get<{ content: CommentedRequest[] }>('/api/v1/time-off-requests?state=PENDING&size=100'),
        admin.get<{ content: Identified[] }>('/api/v1/notifications'),
        owner.get<{ current: Identified }>('/api/v1/auth/sessions'),
        owner.get<{ content: Identified[] }>(`/api/v1/holidays?year=${CURRENT_YEAR}`),
        owner.get<Structure>('/api/v1/structure'),
        owner.get<{ content: Administrator[] }>('/api/v1/organisation/administrators?size=100'),
    ]);
    const employeeId = firstOf(employees, 'employee').id;
    const reviews = await owner.get<{ content: Identified[] }>(`/api/v1/employees/${employeeId}/reviews`);
    const commented = required(
        requests.body.content.find((request) => request.comments.length > 0),
        'pending request with a comment',
    );
    const department = required(structure.body.departments[0], 'department');
    const task = await commentedTask(admin);
    return {
        ...task,
        organisationId: me.body.organisation.id,
        employeeId,
        reviewId: reviews.status === 200 ? firstOf(reviews, 'review').id : randomUUID(),
        requestId: commented.id,
        commentId: required(commented.comments[0], 'comment').id,
        notificationId: firstOf(notifications, 'notification').id,
        sessionId: sessions.body.current.id,
        holidayId: firstOf(holidays, 'holiday').id,
        departmentId: department.id,
        positionId: required(department.positions[0], 'position').id,
        userId: required(
            administrators.body.content.find((person) => person.role === 'ADMIN'),
            'administrator',
        ).id,
    };
};

/**
 * What the company's owner and admin see of the rows the matrix aims at — taken before and after, it proves that no
 * refused call changed anything.
 */
export const snapshotCompany = async (owner: HttpClient, admin: HttpClient, ids: PathIds): Promise<unknown[]> => {
    const reads = await Promise.all([
        owner.get(`/api/v1/employees/${ids.employeeId}`),
        owner.get(`/api/v1/employees/${ids.employeeId}/reviews`),
        owner.get(`/api/v1/time-off-requests/${ids.requestId}`),
        owner.get(`/api/v1/holidays?year=${CURRENT_YEAR}`),
        owner.get('/api/v1/structure'),
        owner.get('/api/v1/organisation'),
        owner.get('/api/v1/organisation/administrators?size=100'),
        owner.get('/api/v1/billing'),
        admin.get('/api/v1/notifications?size=100'),
        owner.get('/api/v1/employees/summary'),
        owner.get(`/api/v1/tasks/${ids.taskId}`),
        owner.get('/api/v1/tasks'),
    ]);
    return reads.map((read) => (read.status === 200 ? read.body : outcome(read)));
};
