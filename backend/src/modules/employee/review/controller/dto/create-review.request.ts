import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { AmountInputSchema } from '../../../../../common/dto/money';
import { richTextDocSchema } from '../../../../../common/dto/rich-text';
import { REVIEW_STATUSES, ReviewStatus } from '../../service/review-status';

export const TITLE_MAX_LENGTH = 150;
export const MAX_RESPONSIBLES = 10;

const feedback = richTextDocSchema('validation.feedback.textTooLong').nullable().optional();

export const ReviewStatusSchema = z.enum(REVIEW_STATUSES).meta({ id: 'ReviewStatus' });

const ReviewFieldsSchema = z.object({
    title: z
        .string({ error: 'validation.title.required' })
        .trim()
        .min(1, 'validation.title.required')
        .max(TITLE_MAX_LENGTH, 'validation.title.tooLong'),
    reviewedAt: z.iso.date('validation.reviewDate.invalid'),
    status: z.enum(REVIEW_STATUSES, { error: 'validation.reviewStatus.required' }),
    salary: AmountInputSchema.optional(),
    responsibleUserIds: z
        .array(z.uuid('validation.invalid'))
        .min(1, 'validation.responsibles.required')
        .max(MAX_RESPONSIBLES, 'validation.responsibles.tooMany'),
    feedback: z.object({ hr: feedback, teamLead: feedback, team: feedback, client: feedback }).default({}),
});

/** A completed review always records the salary (also a CHECK in the database). */
const salaryForCompleted = (
    review: { status: string; salary?: string | undefined },
    context: z.RefinementCtx,
): void => {
    if (review.status === ReviewStatus.COMPLETED && !review.salary) {
        context.addIssue({
            code: 'custom',
            path: ['salary'],
            message: 'validation.salary.requiredForCompleted',
        });
    }
};

export const CreateReviewRequestSchema = ReviewFieldsSchema.superRefine(salaryForCompleted);

export class CreateReviewRequest extends createZodDto(CreateReviewRequestSchema) {}

export const UpdateReviewRequestSchema = ReviewFieldsSchema.extend({
    version: z.number().int().min(0),
}).superRefine(salaryForCompleted);

export class UpdateReviewRequest extends createZodDto(UpdateReviewRequestSchema) {}
