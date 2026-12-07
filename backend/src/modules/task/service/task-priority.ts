export const TaskPriority = {
    LOW: 'LOW',
    MEDIUM: 'MEDIUM',
    HIGH: 'HIGH',
    URGENT: 'URGENT',
} as const;
export type TaskPriority = (typeof TaskPriority)[keyof typeof TaskPriority];

export const TASK_PRIORITIES = Object.values(TaskPriority) as [TaskPriority, ...TaskPriority[]];

export const isTaskPriority = (value: string): value is TaskPriority =>
    (TASK_PRIORITIES as readonly string[]).includes(value);
