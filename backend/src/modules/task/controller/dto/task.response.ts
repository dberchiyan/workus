import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { MAX_PERSON_NAME_LENGTH } from '../../../../common/dto/limits';
import { pageResponseSchema } from '../../../../common/dto/page.response';
import { richTextDocSchema } from '../../../../common/dto/rich-text';
import { TASK_ACTIONS } from '../../../audit/service/audit-action';
import { AuditChangeSchema } from '../../../audit/service/audit-change';
import {
    MAX_ASSIGNED_TASKS,
    MAX_CARDS_PER_COLUMN,
    MAX_TASK_ASSIGNEES,
    MAX_TASK_COMMENTS,
    MAX_TASK_HISTORY,
} from '../../service/task-bounds';
import { TASK_COLUMNS } from '../../service/task-column';
import { TASK_TITLE_MAX_LENGTH, TaskColumnSchema, TaskPrioritySchema } from './task.request';
import { TASK_COMMENT_MAX_LENGTH } from './task-comment.request';

const PersonSchema = z.object({
    id: z.uuid(),
    firstName: z.string().max(MAX_PERSON_NAME_LENGTH),
    lastName: z.string().max(MAX_PERSON_NAME_LENGTH),
});

export const TaskCardSchema = z
    .object({
        id: z.uuid(),
        title: z.string().max(TASK_TITLE_MAX_LENGTH),
        priority: TaskPrioritySchema,
        dueAt: z.iso.date().nullable(),
        isOverdue: z.boolean(),
        column: TaskColumnSchema,
        assignees: z.array(PersonSchema).max(MAX_TASK_ASSIGNEES),
        linkedEmployee: PersonSchema.nullable(),
        commentCount: z.number().int().min(0),
        version: z.number().int().min(0),
    })
    .meta({ id: 'TaskCard' });

export const TaskCommentSchema = z
    .object({
        id: z.uuid(),
        body: z.string().max(TASK_COMMENT_MAX_LENGTH),
        createdAt: z.iso.datetime(),
        editedAt: z.iso.datetime().nullable(),
        author: PersonSchema,
    })
    .meta({ id: 'TaskComment' });

const TaskHistoryEntrySchema = z.object({
    id: z.uuid(),
    action: z.enum(TASK_ACTIONS),
    occurredAt: z.iso.datetime(),
    actor: PersonSchema.nullable(),
    changes: z.array(z.object(AuditChangeSchema.shape)),
});

export const TaskSchema = z
    .object({
        ...TaskCardSchema.shape,
        description: richTextDocSchema('validation.description.textTooLong').nullable(),
        createdAt: z.iso.datetime(),
        creator: PersonSchema,
        comments: z.array(TaskCommentSchema).max(MAX_TASK_COMMENTS),
        history: z.array(TaskHistoryEntrySchema).max(MAX_TASK_HISTORY),
        historyCount: z.number().int().min(0),
    })
    .meta({ id: 'Task' });

export class TaskResponse extends createZodDto(z.object(TaskSchema.shape)) {}

export class TaskCardResponse extends createZodDto(z.object(TaskCardSchema.shape)) {}

export class TaskCommentResponse extends createZodDto(z.object(TaskCommentSchema.shape)) {}

export class TaskBoardResponse extends createZodDto(
    z.object({
        columns: z
            .array(
                z.object({
                    column: TaskColumnSchema,
                    totalElements: z.number().int().min(0),
                    tasks: z.array(TaskCardSchema).max(MAX_CARDS_PER_COLUMN),
                }),
            )
            .max(TASK_COLUMNS.length),
    }),
) {}

export class AssignedTasksResponse extends createZodDto(
    z.object({ content: z.array(TaskCardSchema).max(MAX_ASSIGNED_TASKS) }),
) {}

export class TaskCardPageResponse extends createZodDto(pageResponseSchema(TaskCardSchema)) {}

export class JobRunResponse extends createZodDto(
    z.object({ isSkipped: z.boolean(), count: z.number().int().min(0) }),
) {}
