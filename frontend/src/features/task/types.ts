import type { Operations, Schemas } from '@/shared/types';

export type TaskCard = Schemas['TaskCard_Output'];
export type Task = Schemas['TaskResponse_Output'];
export type TaskBoard = Schemas['TaskBoardResponse_Output'];
export type TaskBoardColumn = TaskBoard['columns'][number];
export type TaskColumn = Schemas['TaskColumn_Output'];
export type TaskPriority = Schemas['TaskPriority_Output'];
export type TaskComment = Schemas['TaskComment_Output'];
export type TaskHistoryEntry = Task['history'][number];
export type TaskChange = TaskHistoryEntry['changes'][number];
export type TaskPerson = TaskCard['assignees'][number];
export type TaskCardPage = Schemas['TaskCardPageResponse_Output'];
export type CreateTaskBody = Schemas['CreateTaskRequest'];
export type UpdateTaskBody = Schemas['UpdateTaskRequest'];
export type PlaceTaskBody = Schemas['PlaceTaskRequest'];
export type TaskBoardQuery = NonNullable<Operations['findTaskBoard']['parameters']['query']>;
export type AssigneeCandidate = Schemas['TaskAssigneeCandidatesResponse_Output']['content'][number];
export type EmployeeOption = Schemas['EmployeeListItem_Output'];

export const TASK_COLUMNS = [
    'BACKLOG',
    'UP_NEXT',
    'IN_PROGRESS',
    'REVIEW',
    'DONE',
] as const satisfies readonly TaskColumn[];
export const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const satisfies readonly TaskPriority[];

const COLUMN_SET: ReadonlySet<string> = new Set(TASK_COLUMNS);
const PRIORITY_SET: ReadonlySet<string> = new Set(TASK_PRIORITIES);
export const isTaskColumn = (value: string): value is TaskColumn => COLUMN_SET.has(value);
export const isTaskPriority = (value: string): value is TaskPriority => PRIORITY_SET.has(value);
