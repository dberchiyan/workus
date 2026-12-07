import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { TaskPrioritySchema } from './task.request';

const flagSchema = z
    .enum(['true', 'false'], { error: 'validation.invalid' })
    .optional()
    .transform((value) => value === 'true');

export class TaskBoardQuery extends createZodDto(
    z.object({
        mine: flagSchema,
        assigneeId: z.uuid('validation.invalid').optional(),
        linkedEmployeeId: z.uuid('validation.invalid').optional(),
        priority: TaskPrioritySchema.optional(),
        isOverdue: flagSchema,
    }),
) {}
