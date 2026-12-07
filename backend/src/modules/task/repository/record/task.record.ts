import type { Prisma } from '../../../../generated/prisma/client';
import { MAX_TASK_ASSIGNEES, MAX_TASK_COMMENTS } from '../../service/task-bounds';

const personSelect = { id: true, firstName: true, lastName: true } satisfies Prisma.UserSelect;

export const taskCardSelect = {
    id: true,
    title: true,
    priority: true,
    boardColumn: true,
    dueAt: true,
    version: true,
    assignees: {
        select: { user: { select: personSelect } },
        orderBy: [{ user: { firstName: 'asc' } }, { user: { lastName: 'asc' } }],
        take: MAX_TASK_ASSIGNEES,
    },
    linkedEmployee: { select: { id: true, user: { select: personSelect } } },
    _count: { select: { comments: true } },
} satisfies Prisma.TaskSelect;
export type TaskCardRecord = Prisma.TaskGetPayload<{ select: typeof taskCardSelect }>;

export const taskCommentSelect = {
    id: true,
    body: true,
    createdAt: true,
    editedAt: true,
    author: { select: personSelect },
} satisfies Prisma.TaskCommentSelect;
export type TaskCommentRecord = Prisma.TaskCommentGetPayload<{ select: typeof taskCommentSelect }>;

export const taskDetailSelect = {
    ...taskCardSelect,
    description: true,
    createdAt: true,
    creator: { select: personSelect },
    comments: {
        select: taskCommentSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: MAX_TASK_COMMENTS,
    },
} satisfies Prisma.TaskSelect;
export type TaskDetailRecord = Prisma.TaskGetPayload<{ select: typeof taskDetailSelect }>;

export const taskStateSelect = {
    id: true,
    organisationId: true,
    title: true,
    priority: true,
    boardColumn: true,
    rank: true,
    dueAt: true,
    doneAt: true,
    description: true,
    createdBy: true,
    version: true,
    assignees: {
        select: { user: { select: personSelect } },
        orderBy: { userId: 'asc' },
        take: MAX_TASK_ASSIGNEES,
    },
    linkedEmployee: { select: { id: true, user: { select: personSelect } } },
} satisfies Prisma.TaskSelect;
export type TaskStateRecord = Prisma.TaskGetPayload<{ select: typeof taskStateSelect }>;

export const taskNoticeSelect = {
    id: true,
    organisationId: true,
    title: true,
    dueAt: true,
    assignees: { select: { userId: true }, take: MAX_TASK_ASSIGNEES },
} satisfies Prisma.TaskSelect;
export type TaskNoticeRecord = Prisma.TaskGetPayload<{ select: typeof taskNoticeSelect }>;
