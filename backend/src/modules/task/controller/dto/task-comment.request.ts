import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const TASK_COMMENT_MAX_LENGTH = 1000;

export class TaskCommentRequest extends createZodDto(
    z.object({
        body: z
            .string({ error: 'validation.taskComment.required' })
            .trim()
            .min(1, 'validation.taskComment.required')
            .max(TASK_COMMENT_MAX_LENGTH, 'validation.taskComment.tooLong'),
    }),
) {}
