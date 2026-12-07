import { expect, type Locator, type Page } from '@playwright/test';

import { NamedDialog } from './confirm-dialog.ts';

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How far apart the mouse's moves are while dragging, so the drag library sees a drag and not a click. */
const DRAG_STEPS = 12;
/** Where the mouse takes hold of a card: inside its padding, off the title link (a link would start a native drag). */
const GRIP_OFFSET_PX = 6;

/** The task board: five columns of cards, quick add, filters, drag and drop. */
export class TaskBoardPage {
    readonly heading: Locator;
    readonly newTaskButton: Locator;
    readonly filters: Locator;

    constructor(private readonly page: Page) {
        this.heading = page.getByRole('heading', { name: 'Tasks', level: 1 });
        this.newTaskButton = page.getByRole('button', { name: 'New task' });
        this.filters = page.getByRole('group', { name: 'Filters' });
    }

    async goto(query = ''): Promise<void> {
        await this.page.goto(`/tasks${query}`);
    }

    /** A column by its name ("Backlog", "In progress", …). */
    column(name: string): Locator {
        return this.page.getByRole('region', { name, exact: true });
    }

    /** A card found by its title, anywhere on the board or inside one column. */
    card(title: string, column?: string): Locator {
        const scope = column ? this.column(column) : this.page.getByRole('main');
        return scope.getByRole('listitem').filter({ has: this.page.getByRole('link', { name: title, exact: true }) });
    }

    /** The title link that opens a card. */
    cardLink(title: string): Locator {
        return this.page.getByRole('main').getByRole('link', { name: title, exact: true });
    }

    /** The keyboard handle of a card the viewer may move. */
    moveHandle(title: string): Locator {
        return this.page.getByRole('button', { name: `Move “${title}”`, exact: true });
    }

    quickAdd(column: string): Locator {
        return this.page.getByRole('textbox', { name: `Add a task to ${column}`, exact: true });
    }

    filter(name: 'Mine' | 'Overdue'): Locator {
        return this.filters.getByRole('checkbox', { name, exact: true });
    }

    /** The search-as-you-type filter by a person: "Assignee" or "Employee" (the employee a task is about). */
    personFilter(name: 'Assignee' | 'Employee'): Locator {
        return this.filters.getByRole('combobox', { name, exact: true });
    }

    priorityFilter(): Locator {
        return this.filters.getByRole('combobox', { name: 'Priority' });
    }

    async filterByPriority(priority: string): Promise<void> {
        await this.priorityFilter().click();
        await this.page.getByRole('option', { name: priority, exact: true }).click();
    }

    /** Drags a card with the mouse into a column, as a person does: press, move in steps, release over the column. */
    async dragWithMouse(title: string, toColumn: string): Promise<void> {
        const card = await this.card(title).boundingBox();
        const target = await this.column(toColumn).boundingBox();
        if (!card || !target) {
            throw new Error(`Cannot drag “${title}” to ${toColumn}: not on screen`);
        }
        await this.page.mouse.move(card.x + GRIP_OFFSET_PX, card.y + GRIP_OFFSET_PX);
        await this.page.mouse.down();
        await this.page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: DRAG_STEPS });
        await this.page.mouse.move(target.x + target.width / 2, target.y + target.height / 2 + 1, { steps: 2 });
        await this.page.mouse.up();
    }

    /**
     * Picks a card up by its handle with Space, presses the arrow keys and drops it with Space — each key once the drag
     * has announced where the card is (what a screen reader hears), as a person waits for it.
     */
    async dragWithKeyboard(title: string, move: { from: string; arrows: string[]; to: string }): Promise<void> {
        const over = (column: string): Locator =>
            this.announcement(new RegExp(`^Task ${escape(title)} is in ${escape(column)}, `));
        await this.moveHandle(title).focus();
        await this.page.keyboard.press('Space');
        await expect(over(move.from)).toBeAttached();
        await expect(this.moveHandle(title)).toHaveAttribute('aria-pressed', 'true');
        await this.nextFrames();
        for (const arrow of move.arrows) {
            await this.page.keyboard.press(arrow);
        }
        await expect(over(move.to)).toBeAttached();
        await this.page.keyboard.press('Space');
        await expect(
            this.announcement(new RegExp(`^Task ${escape(title)} was dropped in ${escape(move.to)}, `)),
        ).toBeAttached();
    }

    /**
     * Lets the browser paint twice: the drag library measures the columns in the frame after a card is picked up, and
     * a person's next key never comes sooner. A wait for rendering, not for time.
     */
    private async nextFrames(): Promise<void> {
        await this.page.evaluate(
            async () =>
                new Promise<void>((resolve) => {
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            resolve();
                        });
                    });
                }),
        );
    }

    /** What the drag and drop says to screen readers (its live region). */
    announcement(text: string | RegExp): Locator {
        return this.page.getByRole('status').filter({ hasText: text });
    }
}

/** One task opened over the board (`?task=<id>`): its column, fields, comments, history and Delete. */
export class TaskDialog {
    readonly dialog: Locator;
    readonly notFound: Locator;

    constructor(
        private readonly page: Page,
        title: string,
    ) {
        this.dialog = page.getByRole('dialog', { name: new RegExp(`^${escape(title)}`) });
        this.notFound = page.getByRole('dialog').getByRole('heading', { name: 'Task not found' });
    }

    columnSelect(): Locator {
        return this.dialog.getByRole('combobox', { name: 'Column' });
    }

    /** Moves the task without dragging (WCAG 2.5.7): the Column select. */
    async moveTo(column: string): Promise<void> {
        await this.columnSelect().click();
        await this.page.getByRole('option', { name: column, exact: true }).click();
    }

    async openHistory(): Promise<void> {
        await this.dialog.getByRole('tab', { name: 'History' }).click();
    }

    /** The history entries, newest first. */
    historyEntries(): Locator {
        return this.dialog.getByRole('tabpanel').getByRole('listitem');
    }

    button(name: string): Locator {
        return this.dialog.getByRole('button', { name, exact: true });
    }

    async close(): Promise<void> {
        await this.page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    }
}

/** The New task dialog: title, column, priority, assignees and the rest. */
export class NewTaskDialog {
    readonly form: NamedDialog;

    constructor(private readonly page: Page) {
        this.form = new NamedDialog(page, 'New task');
    }

    async create(task: {
        title: string;
        priority: string;
        assignee: { lastName: string; fullName: string };
    }): Promise<void> {
        await this.form.field('Title').fill(task.title);
        await this.form.dialog.getByRole('combobox', { name: 'Priority' }).click();
        await this.page.getByRole('option', { name: task.priority, exact: true }).click();
        await expect(this.page.getByRole('listbox')).toBeHidden();
        await this.form.dialog.getByRole('combobox', { name: 'Assignees' }).pressSequentially(task.assignee.lastName);
        await this.page.getByRole('option', { name: new RegExp(`^${escape(task.assignee.fullName)}`) }).click();
        await this.form.button('Create task').click();
    }
}

/** The review step before a task is deleted. */
export const deleteTaskReview = (page: Page, title: string): NamedDialog => new NamedDialog(page, `Delete “${title}”?`);
