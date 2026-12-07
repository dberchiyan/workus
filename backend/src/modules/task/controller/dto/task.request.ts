import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { richTextDocSchema } from '../../../../common/dto/rich-text';
import { MAX_TASK_ASSIGNEES } from '../../service/task-bounds';
import { TASK_COLUMNS } from '../../service/task-column';
import { TASK_PRIORITIES } from '../../service/task-priority';

export const TASK_TITLE_MAX_LENGTH = 200;

export const TaskColumnSchema = z
    .enum(TASK_COLUMNS, { error: 'validation.taskColumn.required' })
    .meta({ id: 'TaskColumn' });
export const TaskPrioritySchema = z
    .enum(TASK_PRIORITIES, { error: 'validation.taskPriority.required' })
    .meta({ id: 'TaskPriority' });

const versionSchema = z.number().int().min(0);

const TaskFieldsSchema = z.object({
    title: z
        .string({ error: 'validation.taskTitle.required' })
        .trim()
        .min(1, 'validation.taskTitle.required')
        .max(TASK_TITLE_MAX_LENGTH, 'validation.taskTitle.tooLong'),
    priority: TaskPrioritySchema,
    description: richTextDocSchema('validation.description.textTooLong').nullable().optional(),
    dueAt: z.iso.date('validation.dueDate.invalid').nullable().optional(),
    assigneeIds: z
        .array(z.uuid('validation.invalid'), { error: 'validation.assignees.required' })
        .min(1, 'validation.assignees.required')
        .max(MAX_TASK_ASSIGNEES, 'validation.assignees.tooMany'),
    linkedEmployeeId: z.uuid('validation.invalid').nullable().optional(),
});

export class CreateTaskRequest extends createZodDto(TaskFieldsSchema.extend({ column: TaskColumnSchema })) {}

export class UpdateTaskRequest extends createZodDto(TaskFieldsSchema.extend({ version: versionSchema })) {}

export class PlaceTaskRequest extends createZodDto(
    z.object({
        column: TaskColumnSchema,
        afterTaskId: z.uuid('validation.invalid').nullable(),
        beforeTaskId: z.uuid('validation.invalid').nullable(),
        version: versionSchema,
    }),
) {}
