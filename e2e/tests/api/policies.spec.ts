import { ACCOUNTS } from '../../support/accounts.ts';
import { ApiSession } from '../../support/api.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { HttpClient } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';
import {
    ACCESS,
    ADMIN_ACCESS,
    callRoute,
    errorCode,
    fillPath,
    hasPathId,
    OWNERSHIP_ACCESS,
    type PathIds,
    pathParams,
    readCompanyIds,
    required,
    type Route,
    routeName,
    ROUTES,
    routesWith,
    servedOperations,
    TASK_ACCESS,
    unknownIds,
} from '../../support/policy-helpers.ts';
import { createTaskOk, readTask, type Task, TASKS } from '../../support/task-helpers.ts';

const NOT_A_UUID = 'not-a-uuid';

interface Comment {
    id: string;
    body: string;
}

interface Request {
    id: string;
    status: string;
    responsibles: { id: string }[];
    comments: Comment[];
}

interface Notification {
    id: string;
    readAt: string | null;
}

test.describe('API policies', () => {
    let visitor: HttpClient;
    let owner: HttpClient;
    let admin: HttpClient;
    let employee: HttpClient;
    let colleague: HttpClient;
    let platformAdmin: HttpClient;
    let ids: PathIds;
    let ownerId: string;
    let colleagueEmployeeId: string;

    test.beforeAll(async ({ playwright }) => {
        resetRateLimits();
        const { request } = playwright;
        [visitor, owner, admin, employee, platformAdmin] = await Promise.all([
            HttpClient.anonymous(request),
            HttpClient.signedIn(request, ACCOUNTS.osdbOwner),
            HttpClient.signedIn(request, ACCOUNTS.osdbAdmin),
            HttpClient.signedIn(request, ACCOUNTS.osdbEmployee),
            HttpClient.signedIn(request, ACCOUNTS.platformAdmin),
        ]);
        const arranger = await ApiSession.signIn(request, ACCOUNTS.osdbOwner);
        const person = newPerson('osdb.io');
        const hired = await arranger.hire(person);
        ownerId = (await arranger.me()).id;
        await arranger.dispose();
        colleagueEmployeeId = hired.id;
        colleague = await HttpClient.signedIn(request, { email: person.email, password: hired.temporaryPassword });
        ids = await readCompanyIds(owner, admin);
    });

    test.afterAll(async () => {
        await Promise.all(
            [visitor, owner, admin, employee, colleague, platformAdmin].map(async (client) => client.dispose()),
        );
    });

    /** Platform routes are called by the platform admin, every other route by the company owner (all authorities). */
    const callerFor = (route: Route): HttpClient => (route.access === ACCESS.PLATFORM ? platformAdmin : owner);

    /** Every route with a `{taskId}`, by its path and method. */
    const taskRoutes = (): Route[] => ROUTES.filter((route) => route.path.includes('{taskId}'));

    const routeOf = (method: Route['method'], path: string): Route =>
        required(
            ROUTES.find((route) => route.method === method && route.path === path),
            `${method} ${path}`,
        );

    /** A fresh task given to the given people, about the given employee, with a comment of the owner's on it. */
    const taskWithComment = async (
        assigneeIds: string[],
        linkedEmployeeId: string | null,
    ): Promise<{ task: Task; ids: PathIds }> => {
        const task = await createTaskOk(owner, { assigneeIds, linkedEmployeeId });
        const comment = await owner.post<{ id: string }>(
            `${TASKS}/${task.id}/comments`,
            { body: 'Please start with the checklist.' },
            { idempotencyKey: true },
        );
        expect(comment.status).toBe(200);
        return { task, ids: { ...ids, taskId: task.id, taskCommentId: comment.body.id } };
    };

    /** Reads one of the employee's own requests that is still pending, with its comments. */
    const ownPendingRequest = async (): Promise<Request> => {
        const own = await employee.get<{ content: Request[] }>('/api/v1/time-off/requests?size=100');
        return required(
            own.body.content.find((request) => request.status === 'PENDING'),
            'pending request of the employee',
        );
    };

    test('the route table covers every operation the backend serves', async ({ playwright }) => {
        const served = await servedOperations(playwright.request);

        expect(ROUTES.map(routeName).toSorted()).toEqual(served.toSorted());
        expect(served).toHaveLength(101);
    });

    test('a visitor gets 401 on every route that is not public, and the public billing info stays open', async () => {
        for (const route of ROUTES.filter((candidate) => candidate.access !== ACCESS.PUBLIC)) {
            const result = await callRoute(visitor, route, fillPath(route, unknownIds()));
            expect.soft(result.status, routeName(route)).toBe(401);
            expect.soft(errorCode(result), routeName(route)).toBe('UNAUTHORIZED');
        }
        expect((await visitor.get('/api/v1/billing/info')).status).toBe(200);
    });

    test('every route with an id: a non-UUID id answers 400 INVALID_PARAMETER naming it', async () => {
        for (const route of ROUTES.filter(hasPathId)) {
            const caller = callerFor(route);
            for (const param of pathParams(route)) {
                const result = await callRoute(caller, route, fillPath(route, unknownIds(), { [param]: NOT_A_UUID }));
                const name = `${routeName(route)} with {${param}}`;
                expect.soft(result.status, name).toBe(400);
                expect.soft(errorCode(result), name).toBe('INVALID_PARAMETER');
                expect.soft(JSON.stringify(result.body), name).toContain(param);
            }
        }
    });

    test('every admin, task and platform route with an id: an unknown id answers 404 to its admin', async () => {
        const routes = routesWith([...ADMIN_ACCESS, ...TASK_ACCESS, ACCESS.PLATFORM]).filter(hasPathId);
        expect(routes.length).toBeGreaterThan(30);
        for (const route of routes) {
            const caller = callerFor(route);
            const result = await callRoute(caller, route, fillPath(route, unknownIds()));
            expect.soft(result.status, routeName(route)).toBe(404);
            expect.soft(errorCode(result), routeName(route)).toBe('RESOURCE_NOT_FOUND');
        }
    });

    test('an unknown id answers 403 to the owner on every ownership route', async () => {
        for (const route of routesWith(OWNERSHIP_ACCESS)) {
            const result = await callRoute(owner, route, fillPath(route, unknownIds()));
            expect.soft(result.status, routeName(route)).toBe(403);
        }
    });

    test('/employees/{employeeId}/reviews/{reviewId}: the owner gets 404 for another employee’s review', async () => {
        const employees = await owner.get<{ content: { id: string }[] }>('/api/v1/employees?size=2');
        const other = required(
            employees.body.content.find((item) => item.id !== ids.employeeId),
            'second employee',
        );
        const reviewRoutes = ROUTES.filter((route) => route.path.endsWith('/reviews/{reviewId}'));

        for (const route of reviewRoutes) {
            const result = await callRoute(owner, route, fillPath(route, { ...ids, employeeId: other.id }));
            expect.soft(result.status, routeName(route)).toBe(404);
        }
        expect((await owner.get(`/api/v1/employees/${ids.employeeId}/reviews/${ids.reviewId}`)).status).toBe(200);
    });

    test('POST /time-off/requests/{requestId}/cancel|comments: a colleague and an admin get 403', async () => {
        const request = await ownPendingRequest();
        const routes = ROUTES.filter((route) => route.access === ACCESS.OWN && route.path.includes('{requestId}'));

        for (const caller of [colleague, admin]) {
            for (const route of routes) {
                const result = await callRoute(caller, route, fillPath(route, { ...ids, requestId: request.id }));
                expect.soft(result.status, routeName(route)).toBe(403);
            }
        }
        const after = await ownPendingRequest();
        expect(after.id).toBe(request.id);
        expect(after.comments).toEqual(request.comments);
    });

    test('PUT|DELETE /time-off-requests/{requestId}/comments/{commentId}: anyone but the author gets 403', async () => {
        const request = await ownPendingRequest();
        const posted = await admin.post<Comment>(
            `/api/v1/time-off-requests/${request.id}/comments`,
            { body: 'Please hand over the release notes first.' },
            { idempotencyKey: true },
        );
        expect(posted.status).toBe(200);
        const routes = routesWith([ACCESS.AUTHOR]);

        for (const caller of [owner, employee, colleague]) {
            for (const route of routes) {
                const path = fillPath(route, { ...ids, requestId: request.id, commentId: posted.body.id });
                expect.soft((await callRoute(caller, route, path)).status, routeName(route)).toBe(403);
            }
        }
        const after = await admin.get<Request>(`/api/v1/time-off-requests/${request.id}`);
        expect(after.body.comments.find((comment) => comment.id === posted.body.id)?.body).toBe(posted.body.body);
    });

    test('PUT|DELETE /time-off-requests/{requestId}/comments/{commentId}: the author on another request gets 403', async () => {
        const request = await ownPendingRequest();
        const posted = await admin.post<Comment>(
            `/api/v1/time-off-requests/${request.id}/comments`,
            { body: 'Approved on my side once the handover is done.' },
            { idempotencyKey: true },
        );
        const pending = await admin.get<{ content: Request[] }>('/api/v1/time-off-requests?state=PENDING&size=100');
        const other = required(
            pending.body.content.find((item) => item.id !== request.id),
            'second pending request',
        );

        for (const route of routesWith([ACCESS.AUTHOR])) {
            const path = fillPath(route, { ...ids, requestId: other.id, commentId: posted.body.id });
            expect.soft((await callRoute(admin, route, path)).status, routeName(route)).toBe(403);
        }
        const after = await admin.get<Request>(`/api/v1/time-off-requests/${request.id}`);
        expect(after.body.comments.find((comment) => comment.id === posted.body.id)?.body).toBe(posted.body.body);
    });

    test('PUT /notifications/{notificationId}/read: another user of the company gets 403', async () => {
        const request = await ownPendingRequest();
        await admin.post(
            `/api/v1/time-off-requests/${request.id}/comments`,
            { body: 'Noted — enjoy the time off.' },
            { idempotencyKey: true },
        );
        const unread = async (): Promise<Notification | undefined> =>
            (await employee.get<{ content: Notification[] }>('/api/v1/notifications')).body.content.find(
                (notice) => notice.readAt === null,
            );
        await expect.poll(async () => (await unread())?.id).toBeDefined();
        const notice = required(await unread(), 'unread notification of the employee');

        for (const caller of [admin, owner, colleague]) {
            const result = await caller.put(`/api/v1/notifications/${notice.id}/read`);
            expect.soft(result.status).toBe(403);
        }
        const after = await employee.get<{ content: Notification[] }>('/api/v1/notifications');
        expect(after.body.content.find((item) => item.id === notice.id)?.readAt).toBeNull();
    });

    test('/tasks/{taskId}…: an employee gets 403 on creating, and on every route of a task not given to or about them', async () => {
        const { task, ids: taskIds } = await taskWithComment([ownerId], null);

        const created = await callRoute(employee, routeOf('POST', '/api/v1/tasks'), '/api/v1/tasks');
        expect.soft(created.status, 'POST /api/v1/tasks').toBe(403);
        for (const route of taskRoutes()) {
            const real = await callRoute(employee, route, fillPath(route, taskIds));
            const unknown = await callRoute(employee, route, fillPath(route, unknownIds()));
            expect.soft(real.status, routeName(route)).toBe(403);
            expect.soft(unknown.status, `${routeName(route)} with unknown ids`).toBe(403);
        }
        const after = await readTask(owner, task.id);
        expect(after).toMatchObject({ column: 'BACKLOG', version: task.version, commentCount: 1 });
        expect(after.history.map((entry) => entry.action)).toEqual(['task.created']);
    });

    test('/tasks/{taskId}…: an employee the task is only about reads it, and gets 403 on moving, commenting, editing and deleting', async () => {
        const { task, ids: taskIds } = await taskWithComment([ownerId], colleagueEmployeeId);
        const read = routeOf('GET', '/api/v1/tasks/{taskId}');

        expect((await callRoute(colleague, read, fillPath(read, taskIds))).status).toBe(200);
        for (const route of taskRoutes().filter((candidate) => candidate !== read)) {
            const result = await callRoute(colleague, route, fillPath(route, taskIds));
            expect.soft(result.status, routeName(route)).toBe(403);
        }
        const after = await readTask(owner, task.id);
        expect(after).toMatchObject({ column: 'BACKLOG', version: task.version, commentCount: 1 });
    });

    test('/tasks/{taskId}…: an assignee reads, moves and comments, and gets 403 on editing, deleting and the owner’s comment', async () => {
        const colleagueId = (await colleague.get<{ id: string }>('/api/v1/auth/me')).body.id;
        const { task, ids: taskIds } = await taskWithComment([colleagueId], null);
        const path = (route: Route): string => fillPath(route, taskIds);
        const allowed = [
            routeOf('GET', '/api/v1/tasks/{taskId}'),
            routeOf('PUT', '/api/v1/tasks/{taskId}/placement'),
            routeOf('POST', '/api/v1/tasks/{taskId}/comments'),
        ];

        for (const route of allowed) {
            expect.soft((await callRoute(colleague, route, path(route))).status, routeName(route)).toBe(200);
        }
        for (const route of taskRoutes().filter((candidate) => !allowed.includes(candidate))) {
            expect.soft((await callRoute(colleague, route, path(route))).status, routeName(route)).toBe(403);
        }
        const after = await readTask(owner, task.id);
        expect(after.title).toBe(task.title);
        expect(after.comments.map((comment) => comment.id)).toContain(taskIds.taskCommentId);
    });

    test('GET /employees/{employeeId}/tasks and /task-assignee-candidates: an employee gets 403', async () => {
        for (const route of [
            routeOf('GET', '/api/v1/employees/{employeeId}/tasks'),
            routeOf('GET', '/api/v1/task-assignee-candidates'),
        ]) {
            const result = await callRoute(
                employee,
                route,
                fillPath(route, { ...ids, employeeId: colleagueEmployeeId }),
            );
            expect.soft(result.status, routeName(route)).toBe(403);
        }
    });

    test('POST /task-due-reminder-runs: an owner, an admin and an employee get 403', async () => {
        for (const caller of [owner, admin, employee]) {
            const result = await caller.post('/api/v1/task-due-reminder-runs');
            expect.soft(result.status).toBe(403);
            expect.soft(errorCode(result)).toBe('FORBIDDEN');
        }
    });

    test('DELETE /auth/sessions/{sessionId}: another user of the company gets 403', async () => {
        const sessions = await employee.get<{ current: { id: string } }>('/api/v1/auth/sessions');

        for (const caller of [admin, owner, colleague]) {
            const result = await caller.delete(`/api/v1/auth/sessions/${sessions.body.current.id}`);
            expect.soft(result.status).toBe(403);
        }
        expect((await employee.get('/api/v1/auth/me')).status).toBe(200);
    });

    test('POST /time-off-requests/{requestId}/approval|rejection|cancellation: a non-responsible admin gets 403', async () => {
        const me = await owner.get<{ id: string }>('/api/v1/auth/me');
        const pending = await owner.get<{ content: Request[] }>('/api/v1/time-off-requests?state=PENDING&size=100');
        const request = required(
            pending.body.content.find((item) => item.responsibles.every((person) => person.id !== me.body.id)),
            'pending request the owner is not responsible for',
        );
        const decisions: Route[] = routesWith([ACCESS.RESPONSIBLE]);

        for (const route of decisions) {
            const result = await callRoute(owner, route, fillPath(route, { ...ids, requestId: request.id }));
            expect.soft(result.status, routeName(route)).toBe(403);
        }
        const after = await owner.get<Request>(`/api/v1/time-off-requests/${request.id}`);
        expect(after.body.status).toBe('PENDING');
    });
});
