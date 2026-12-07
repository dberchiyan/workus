import type { TaskCardRecord } from '../repository/record/task.record';
import type { TaskCard } from './task.types';
import { TaskColumn } from './task-column';

/** Due day before today (UTC) and not Done — the server decides, so the filter and the highlight agree. */
export const isOverdueOn = (task: { dueAt: Date | null; boardColumn: string }, today: Date): boolean =>
    task.dueAt !== null && task.dueAt.getTime() < today.getTime() && task.boardColumn !== TaskColumn.DONE;

export const toTaskCard = (task: TaskCardRecord, today: Date): TaskCard => ({
    task,
    isOverdue: isOverdueOn(task, today),
});
