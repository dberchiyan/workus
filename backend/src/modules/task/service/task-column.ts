export const TaskColumn = {
    BACKLOG: 'BACKLOG',
    UP_NEXT: 'UP_NEXT',
    IN_PROGRESS: 'IN_PROGRESS',
    REVIEW: 'REVIEW',
    DONE: 'DONE',
} as const;
export type TaskColumn = (typeof TaskColumn)[keyof typeof TaskColumn];

export const TASK_COLUMNS = Object.values(TaskColumn) as [TaskColumn, ...TaskColumn[]];

export const isTaskColumn = (value: string): value is TaskColumn => (TASK_COLUMNS as readonly string[]).includes(value);
