import { z } from 'zod';

import { isRichTextDoc, RICH_TEXT_MAX_LENGTH, type RichTextDoc, richTextLength } from '@/shared/lib/rich-text';

import { TASK_COLUMNS, TASK_PRIORITIES } from './types';

export const TASK_LIMITS = { title: 200, assignees: 3, comment: 1000 } as const;

const MESSAGES = {
    titleRequired: 'validation:taskTitle.required',
    titleTooLong: 'validation:taskTitle.tooLong',
    assigneesRequired: 'validation:assignees.required',
    assigneesTooMany: 'validation:assignees.tooMany',
    descriptionTooLong: 'validation:description.textTooLong',
    dueDateInvalid: 'validation:dueDate.invalid',
    commentRequired: 'validation:taskComment.required',
    commentTooLong: 'validation:taskComment.tooLong',
} as const;

export type TaskValidationMessage = (typeof MESSAGES)[keyof typeof MESSAGES];
const MESSAGE_SET: ReadonlySet<string> = new Set(Object.values(MESSAGES));
export const isTaskValidationMessage = (message: string): message is TaskValidationMessage => MESSAGE_SET.has(message);

const personSchema = z.object({ id: z.uuid(), firstName: z.string(), lastName: z.string() });
const pickedPersonSchema = personSchema.extend({ subtitle: z.string() });

/**
 * FORM-1: mirrors `backend/src/modules/task/controller/dto/task.request.ts` (create and update);
 * people are kept whole for the pickers (assignees as the picker's own objects, so its value keeps its
 * identity between renders and the search text survives typing) and sent as ids.
 */
export const taskFormSchema = z.object({
    title: z.string().trim().min(1, MESSAGES.titleRequired).max(TASK_LIMITS.title, MESSAGES.titleTooLong),
    column: z.enum(TASK_COLUMNS),
    priority: z.enum(TASK_PRIORITIES),
    dueAt: z.union([z.literal(''), z.iso.date(MESSAGES.dueDateInvalid)]),
    assignees: z
        .array(pickedPersonSchema)
        .min(1, MESSAGES.assigneesRequired)
        .max(TASK_LIMITS.assignees, MESSAGES.assigneesTooMany),
    linkedEmployee: personSchema.nullable(),
    description: z
        .custom<RichTextDoc | null>((value) => value === null || isRichTextDoc(value))
        .refine(
            (value) => value === null || richTextLength(value) <= RICH_TEXT_MAX_LENGTH,
            MESSAGES.descriptionTooLong,
        ),
});

export type TaskFormValues = z.input<typeof taskFormSchema>;
export type TaskFormOutput = z.output<typeof taskFormSchema>;

/** FORM-1: mirrors `backend/src/modules/task/controller/dto/task-comment.request.ts`. */
export const taskCommentSchema = z.object({
    body: z.string().trim().min(1, MESSAGES.commentRequired).max(TASK_LIMITS.comment, MESSAGES.commentTooLong),
});

export type TaskCommentValues = z.input<typeof taskCommentSchema>;
export type TaskCommentOutput = z.output<typeof taskCommentSchema>;
