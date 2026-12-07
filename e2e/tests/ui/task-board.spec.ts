import { type Locator, type Page } from '@playwright/test';

import { EmployeeProfilePage } from '../../pages/employee-profile-page.ts';
import { NotificationsPanel } from '../../pages/shell-tools.ts';
import { deleteTaskReview, NewTaskDialog, TaskBoardPage, TaskDialog } from '../../pages/task-board.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import { resetRateLimits } from '../../support/db.ts';
import { expect, test } from '../../support/fixtures.ts';
import { type HttpClient } from '../../support/http.ts';
import {
    boardOf,
    createTaskOk,
    editTask,
    newTaskTag,
    placeTaskOk,
    readTask,
    taskPath,
    tomorrow,
    yesterday,
} from '../../support/task-helpers.ts';
import { hireReportingTo, signOut } from '../../support/ui-helpers.ts';

/** Waits for the move the board sends after a drop, so the next step reads what the server keeps. */
const placementSaved = async (page: Page): Promise<void> => {
    await page.waitForResponse(
        (response) => response.url().includes('/placement') && response.request().method() === 'PUT' && response.ok(),
    );
};

/** How the history names each field of an edit, as the app writes it. */
const FIELD_NAMES: Readonly<Record<string, string>> = {
    title: 'the title',
    priority: 'the priority',
    dueAt: 'the due date',
};

const userIdOf = async (client: HttpClient): Promise<string> =>
    (await client.get<{ id: string }>('/api/v1/auth/me')).body.id;

test.beforeAll(() => {
    resetRateLimits();
});

test.describe('Task board', () => {
    test('an admin creates a task in the New task dialog and gives it to an employee found by name', async ({
        apiAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const title = `Prepare the onboarding kit ${newTaskTag()}`;
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const board = new TaskBoardPage(page);

        await board.goto();
        await board.newTaskButton.click();
        await new NewTaskDialog(page).create({ title, priority: 'High', assignee: hire.person });

        const dialog = new TaskDialog(page, title);
        await expect(dialog.columnSelect()).toHaveText('Backlog');
        await dialog.close();
        await expect(board.card(title, 'Backlog')).toContainText(hire.person.fullName);
        await page.reload();
        await expect(board.card(title, 'Backlog')).toContainText('High');
        await signOut(page);
    });

    test('the employee drags a task given to them to In progress with the mouse and to Review with the keyboard; the admin opens it from the bell and moves it to Done', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const title = `Prepare the onboarding kit ${newTaskTag()}`;
        await createTaskOk(admin, {
            title,
            priority: 'HIGH',
            assigneeIds: [await userIdOf(await httpAs(hire.account))],
        });
        const adminPage = await signInAs(ACCOUNTS.osdbAdmin);
        const adminBoard = new TaskBoardPage(adminPage);
        await adminBoard.goto();
        await expect(adminBoard.card(title, 'Backlog')).toBeVisible();

        const employeePage = await signInAs(hire.account);
        const employeeBoard = new TaskBoardPage(employeePage);

        await test.step('the employee drags it to In progress with the mouse; it stays there after a reload', async () => {
            await employeeBoard.goto();
            await expect(employeeBoard.card(title, 'Backlog')).toBeVisible();
            const saved = placementSaved(employeePage);
            await employeeBoard.dragWithMouse(title, 'In progress');
            await saved;
            await expect(employeeBoard.card(title, 'In progress')).toBeVisible();
            await employeePage.reload();
            await expect(employeeBoard.card(title, 'In progress')).toBeVisible();
        });

        await test.step('the employee moves it on to Review with the keyboard: Space, arrow, Space', async () => {
            const saved = placementSaved(employeePage);
            await employeeBoard.dragWithKeyboard(title, { from: 'In progress', arrows: ['ArrowRight'], to: 'Review' });
            await saved;
            await expect(employeeBoard.card(title, 'Review')).toBeVisible();
            await employeePage.reload();
            await expect(employeeBoard.card(title, 'Review')).toBeVisible();
        });

        await test.step('the admin opens the “waiting for review” notice from the bell and moves the task to Done', async () => {
            const notifications = new NotificationsPanel(adminPage);
            await adminPage.reload();
            await notifications.open();
            await notifications.item(new RegExp(`${hire.person.fullName} moved “${title}” to Review`)).click();
            await expect(adminPage).toHaveURL(/\/tasks\?task=[0-9a-f-]{36}$/);
            const dialog = new TaskDialog(adminPage, title);
            await expect(dialog.columnSelect()).toHaveText('Review');
            await dialog.moveTo('Done');
            await expect(dialog.columnSelect()).toHaveText('Done');
            await dialog.openHistory();
            await expect(dialog.historyEntries().first()).toContainText(`${ACCOUNTS.osdbAdmin.name} moved it to Done`);
            await expect(dialog.historyEntries().nth(1)).toContainText(`${hire.person.fullName} moved it to Review`);
            await dialog.close();
            await expect(adminBoard.card(title, 'Done')).toBeVisible();
            await adminPage.reload();
            await expect(adminBoard.card(title, 'Done')).toBeVisible();
        });

        const task = (await boardOf(await httpAs(hire.account))).columns.flatMap((column) => column.tasks)[0];
        expect(task).toMatchObject({ title, column: 'DONE', priority: 'HIGH' });
        await signOut(employeePage);
        await signOut(adminPage);
    });

    test('a task notice opens the task on the board, and back closes it and keeps the board’s filter', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employeeId = await userIdOf(await httpAs(hire.account));
        const urgent = await createTaskOk(admin, {
            title: `Sign the handbook ${newTaskTag()}`,
            priority: 'HIGH',
            assigneeIds: [employeeId],
        });
        const later = await createTaskOk(admin, {
            title: `Return the old badge ${newTaskTag()}`,
            priority: 'LOW',
            assigneeIds: [employeeId],
        });
        const page = await signInAs(hire.account);
        const board = new TaskBoardPage(page);
        const notifications = new NotificationsPanel(page);

        await test.step('the notice opens the task in place', async () => {
            await notifications.open();
            await notifications.item(new RegExp(`gave you the task “${urgent.title}”`)).click();
            await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${urgent.id}$`));
            const dialog = new TaskDialog(page, urgent.title);
            await expect(dialog.columnSelect()).toHaveText('Backlog');
            await dialog.close();
            await expect(page.getByRole('dialog')).toBeHidden();
        });

        await test.step('on a filtered board, opening a card and going back closes it and keeps the filter', async () => {
            await board.filterByPriority('High');
            await expect(page).toHaveURL(/[?&]priority=HIGH/);
            await expect(board.cardLink(later.title)).toBeHidden();
            await board.cardLink(urgent.title).click();
            await expect(page).toHaveURL(new RegExp(`task=${urgent.id}`));
            await expect(page).toHaveURL(/priority=HIGH/);
            await expect(new TaskDialog(page, urgent.title).dialog).toBeVisible();
            await page.goBack();
            await expect(page.getByRole('dialog')).toBeHidden();
            await expect(page).toHaveURL(/\/tasks\?priority=HIGH$/);
            await expect(board.priorityFilter()).toHaveText('High');
            await expect(board.card(urgent.title)).toBeVisible();
            await expect(board.cardLink(later.title)).toBeHidden();
        });

        await signOut(page);
    });

    test('the notice of a deleted task opens the board with “Task not found”', async ({ apiAs, httpAs, signInAs }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(hire.account);
        const task = await createTaskOk(admin, {
            title: `Collect the signed forms ${newTaskTag()}`,
            assigneeIds: [await userIdOf(employee)],
        });
        await placeTaskOk(employee, task, { column: 'REVIEW' });
        expect((await admin.delete(taskPath(task.id))).status).toBe(204);
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const notifications = new NotificationsPanel(page);

        await notifications.open();
        await notifications.item(new RegExp(`moved “${task.title}” to Review`)).click();

        await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
        const dialog = new TaskDialog(page, task.title);
        await expect(dialog.notFound).toBeVisible();
        await expect(page.getByText('This task does not exist any more — it may have been deleted.')).toBeVisible();
        await dialog.close();
        await expect(page.getByRole('dialog')).toBeHidden();
        await signOut(page);
    });

    test('an employee opening the notice of a deleted task reads “Task not found”', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const task = await createTaskOk(admin, {
            title: `Return the old badge ${newTaskTag()}`,
            assigneeIds: [await userIdOf(await httpAs(hire.account))],
        });
        expect((await admin.delete(taskPath(task.id))).status).toBe(204);
        const page = await signInAs(hire.account);
        const notifications = new NotificationsPanel(page);

        await notifications.open();
        await notifications.item(new RegExp(`gave you the task “${task.title}”`)).click();

        await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
        const dialog = new TaskDialog(page, task.title);
        await expect(dialog.notFound).toBeVisible();
        await expect(page.getByText('This task may have been deleted, or it is not shared with you.')).toBeVisible();
        await dialog.close();
        await expect(page.getByRole('dialog')).toBeHidden();
        await signOut(page);
    });

    test('filters live in the URL: Overdue shows only late cards, marked in words; Mine leaves out a task only about me', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const employeeId = await userIdOf(await httpAs(hire.account));
        const late = await createTaskOk(admin, {
            title: `Late ${newTaskTag()}`,
            dueAt: yesterday(),
            assigneeIds: [employeeId],
        });
        const onTime = await createTaskOk(admin, { title: `On time ${newTaskTag()}`, assigneeIds: [employeeId] });
        const about = await createTaskOk(admin, {
            title: `About me ${newTaskTag()}`,
            assigneeIds: [adminId],
            linkedEmployeeId: hire.id,
        });
        const page = await signInAs(hire.account);
        const board = new TaskBoardPage(page);
        await board.goto();

        await test.step('Overdue narrows the board, marks the card with the word, and survives a reload', async () => {
            await expect(board.card(late.title).getByText('Overdue', { exact: true })).toBeVisible();
            await expect(board.card(onTime.title).getByText('Overdue', { exact: true })).toBeHidden();
            await board.filter('Overdue').click();
            await expect(board.filter('Overdue')).toBeChecked();
            await expect(page).toHaveURL(/[?&]overdue=true/);
            await expect(board.card(onTime.title)).toBeHidden();
            await expect(board.card(about.title)).toBeHidden();
            await page.reload();
            await expect(board.filter('Overdue')).toBeChecked();
            await expect(board.card(late.title).getByText('Overdue', { exact: true })).toBeVisible();
            await expect(board.card(onTime.title)).toBeHidden();
            await board.filter('Overdue').click();
            await expect(board.filter('Overdue')).not.toBeChecked();
            await expect(page).not.toHaveURL(/overdue/);
        });

        await test.step('Mine keeps the tasks given to me and leaves out the one only about me', async () => {
            await expect(board.card(about.title)).toBeVisible();
            await board.filter('Mine').click();
            await expect(board.filter('Mine')).toBeChecked();
            await expect(page).toHaveURL(/[?&]mine=true/);
            await expect(board.card(about.title)).toBeHidden();
            await expect(board.card(onTime.title)).toBeVisible();
            await expect(board.card(late.title)).toBeVisible();
        });

        await signOut(page);
    });

    /**
     * Bug: once a person is chosen in the Employee filter, typing another name is wiped as soon as the search answers —
     * the list narrows to the typed name, then the field shows the chosen person's full name again. `board-filters.tsx`
     * picks the filter's value from the current search results (`options.find(…) ?? people.get(…)`), so a new search
     * hands `PersonFilter` a different object for the same person, and MUI's Autocomplete resets its text whenever
     * `value` changes.
     */
    test('typing in the Employee filter after a person is chosen keeps the text, narrows the list and switches the board', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const admin = await apiAs(ACCOUNTS.osdbAdmin);
        const [first, second] = [await hireReportingTo(admin), await hireReportingTo(admin)];
        const http = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(http);
        const [aboutFirst, aboutSecond] = [
            await createTaskOk(http, {
                title: `Plan ${newTaskTag()}`,
                assigneeIds: [adminId],
                linkedEmployeeId: first.id,
            }),
            await createTaskOk(http, {
                title: `Plan ${newTaskTag()}`,
                assigneeIds: [adminId],
                linkedEmployeeId: second.id,
            }),
        ];
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const board = new TaskBoardPage(page);
        const filter = board.personFilter('Employee');
        const option = (name: string): Locator => page.getByRole('option', { name, exact: true });
        await board.goto();

        await test.step('choosing the first person narrows the board to the task about them', async () => {
            await filter.pressSequentially(first.person.lastName);
            await option(first.person.fullName).click();
            await expect(page).toHaveURL(new RegExp(`[?&]linked=${first.id}`));
            await expect(board.card(aboutFirst.title)).toBeVisible();
            await expect(board.cardLink(aboutSecond.title)).toBeHidden();
        });

        await test.step('typing another name over the choice keeps what is typed and lists only who matches', async () => {
            await filter.click();
            await filter.press('ControlOrMeta+a');
            await filter.pressSequentially(second.person.lastName);
            await expect(option(second.person.fullName)).toBeVisible();
            await expect(option(first.person.fullName)).toBeHidden();
            await expect(filter).toHaveValue(second.person.lastName);
        });

        await test.step('choosing the second person switches the board to the task about them', async () => {
            await option(second.person.fullName).click();
            await expect(filter).toHaveValue(second.person.fullName);
            await expect(page).toHaveURL(new RegExp(`[?&]linked=${second.id}`));
            await expect(board.card(aboutSecond.title)).toBeVisible();
            await expect(board.cardLink(aboutFirst.title)).toBeHidden();
        });

        await signOut(page);
    });

    test('the history names every field an edit changed as one list: “changed the title and the priority”', async ({
        httpAs,
        signInAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const created = await createTaskOk(admin, {
            title: `Draft the rota ${newTaskTag()}`,
            priority: 'LOW',
            assigneeIds: [await userIdOf(admin)],
        });
        const twoFields = await editTask(admin, created, { title: `${created.title} v2`, priority: 'HIGH' });
        expect(twoFields.status, JSON.stringify(twoFields.body)).toBe(200);
        const threeFields = await editTask(admin, twoFields.body, {
            title: `${created.title} v3`,
            priority: 'URGENT',
            dueAt: tomorrow(),
        });
        expect(threeFields.status, JSON.stringify(threeFields.body)).toBe(200);
        const [latest, earlier] = (await readTask(admin, created.id)).history.map((entry) =>
            entry.changes.map((change) => FIELD_NAMES[change.field] ?? change.field),
        );
        expect(earlier?.toSorted()).toEqual(['the priority', 'the title']);
        expect(latest?.toSorted()).toEqual(['the due date', 'the priority', 'the title']);
        const [a, b, c] = latest ?? [];
        const [d, e] = earlier ?? [];
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const dialog = new TaskDialog(page, threeFields.body.title);
        await new TaskBoardPage(page).goto(`?task=${created.id}`);

        await dialog.openHistory();
        await expect(dialog.historyEntries()).toHaveCount(3);
        await expect(dialog.historyEntries().first()).toContainText(
            `${ACCOUNTS.osdbAdmin.name} changed ${a}, ${b}, and ${c}`,
        );
        await expect(dialog.historyEntries().nth(1)).toContainText(`${ACCOUNTS.osdbAdmin.name} changed ${d} and ${e}`);
        await expect(dialog.historyEntries().nth(2)).toContainText(`${ACCOUNTS.osdbAdmin.name} created the task`);
        await dialog.close();
        await signOut(page);
    });

    test('quick add: Enter adds a Medium card at the top of the column, given to the admin; Esc clears; an empty title adds nothing', async ({
        httpAs,
        signInAs,
    }) => {
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const adminId = await userIdOf(admin);
        const title = `Order the team lunch ${newTaskTag()}`;
        const second = `Book the meeting room ${newTaskTag()}`;
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const board = new TaskBoardPage(page);
        await board.goto();
        const quickAdd = board.quickAdd('Up next');
        const before = (await boardOf(admin)).columns.find((column) => column.column === 'UP_NEXT')?.totalElements ?? 0;

        await test.step('Esc clears what was typed', async () => {
            await quickAdd.fill('Not this one');
            await quickAdd.press('Escape');
            await expect(quickAdd).toHaveValue('');
        });

        await test.step('Enter on an empty or blank title does nothing; Enter on a title adds the card on top', async () => {
            await quickAdd.press('Enter');
            await quickAdd.fill('   ');
            await quickAdd.press('Enter');
            await quickAdd.fill(title);
            await quickAdd.press('Enter');
            await expect(quickAdd).toHaveValue('');
            await expect(board.column('Up next').getByRole('listitem').first()).toContainText(title);
            await quickAdd.fill(second);
            await quickAdd.press('Enter');
            await expect(board.column('Up next').getByRole('listitem').first()).toContainText(second);
            await expect(board.column('Up next').getByRole('listitem').nth(1)).toContainText(title);
        });

        const upNext = (await boardOf(admin)).columns.find((column) => column.column === 'UP_NEXT');
        expect(upNext?.totalElements).toBe(before + 2);
        expect(upNext?.tasks[1]).toMatchObject({ title, priority: 'MEDIUM', assignees: [{ id: adminId }] });
        await signOut(page);
    });

    test('deleting a task asks first, naming it and its comments with Cancel focused; then the card is gone', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employee = await httpAs(hire.account);
        const task = await createTaskOk(admin, {
            title: `Archive the old contracts ${newTaskTag()}`,
            assigneeIds: [await userIdOf(employee)],
        });
        for (const [author, body] of [
            [admin, 'Start with 2019.'],
            [employee, 'On it.'],
        ] as const) {
            expect(
                (await author.post(`${taskPath(task.id)}/comments`, { body }, { idempotencyKey: true })).status,
            ).toBe(200);
        }
        const page = await signInAs(ACCOUNTS.osdbAdmin);
        const board = new TaskBoardPage(page);
        const dialog = new TaskDialog(page, task.title);
        const review = deleteTaskReview(page, task.title);
        await board.goto(`?task=${task.id}`);

        await test.step('the review step names the task and its two comments; Cancel has focus and keeps it', async () => {
            await dialog.button('Delete task').click();
            await expect(
                review.text('The task and its 2 comments are deleted for everyone. Its history stays.'),
            ).toBeVisible();
            await expect(review.button('Cancel')).toBeFocused();
            await review.button('Cancel').click();
            await expect(review.dialog).toBeHidden();
            await expect(dialog.dialog).toBeVisible();
        });

        await test.step('confirming deletes the task: the dialog closes and the card leaves the board', async () => {
            await dialog.button('Delete task').click();
            await review.button('Delete task').click();
            await expect(page.getByRole('dialog')).toBeHidden();
            await expect(board.cardLink(task.title)).toBeHidden();
        });

        expect((await admin.get(taskPath(task.id))).status).toBe(404);
        await signOut(page);
    });

    test('profile → Tasks lists the tasks about the employee; their dashboard’s My tasks lists the nearest given to them', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const employeeId = await userIdOf(await httpAs(hire.account));
        const about = await createTaskOk(admin, {
            title: `Plan the first week ${newTaskTag()}`,
            assigneeIds: [await userIdOf(admin)],
            linkedEmployeeId: hire.id,
        });
        const given = await createTaskOk(admin, {
            title: `Read the handbook ${newTaskTag()}`,
            assigneeIds: [employeeId],
        });
        const adminPage = await signInAs(ACCOUNTS.osdbAdmin);
        const profile = new EmployeeProfilePage(adminPage);

        await test.step('the admin reads the profile’s Tasks tab', async () => {
            await profile.goto(hire.id);
            await profile.openTab('Tasks');
            await expect(
                adminPage.getByRole('main').getByRole('link', { name: about.title, exact: true }),
            ).toBeVisible();
            await expect(
                adminPage.getByRole('main').getByRole('link', { name: given.title, exact: true }),
            ).toBeHidden();
        });

        const employeePage = await signInAs(hire.account);

        await test.step('the employee’s dashboard lists the task in My tasks and opens it on the board', async () => {
            const myTasks = employeePage.getByRole('region', { name: 'My tasks' });
            await expect(myTasks.getByRole('link', { name: given.title, exact: true })).toBeVisible();
            await expect(myTasks.getByRole('link', { name: about.title, exact: true })).toBeHidden();
            await myTasks.getByRole('link', { name: given.title, exact: true }).click();
            const dialog = new TaskDialog(employeePage, given.title);
            await expect(dialog.dialog).toBeVisible();
            await dialog.close();
        });

        await signOut(employeePage);
        await signOut(adminPage);
    });

    test('on a phone the columns scroll sideways and a card still opens @mobile', async ({
        apiAs,
        httpAs,
        signInAs,
    }) => {
        const hire = await hireReportingTo(await apiAs(ACCOUNTS.osdbAdmin));
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const task = await createTaskOk(admin, {
            title: `Hand in the expense report ${newTaskTag()}`,
            assigneeIds: [await userIdOf(await httpAs(hire.account))],
        });
        await placeTaskOk(admin, await readTask(admin, task.id), { column: 'DONE' });
        const page = await signInAs(hire.account);
        const board = new TaskBoardPage(page);
        await board.goto();

        await expect(board.column('Backlog')).toBeInViewport();
        await expect(board.column('Done')).not.toBeInViewport();
        await board.column('Done').scrollIntoViewIfNeeded();
        await expect(board.column('Done')).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await board.cardLink(task.title).click();
        const dialog = new TaskDialog(page, task.title);
        await expect(dialog.dialog).toBeVisible();
        await expect(dialog.columnSelect()).toHaveText('Done');
        await dialog.close();

        await signOut(page);
    });
});
