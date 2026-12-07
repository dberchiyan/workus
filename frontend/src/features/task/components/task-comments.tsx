import { zodResolver } from '@hookform/resolvers/zod';
import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/shared/api/api-error';
import type { ErrorCode } from '@/shared/types';

import { RESERVED_LINE, useFieldMessage } from '../hooks/use-field-message';
import { useAddTaskComment } from '../hooks/use-task-mutations';
import { TASK_LIMITS, type TaskCommentOutput, taskCommentSchema, type TaskCommentValues } from '../schemas';
import type { Task } from '../types';
import { TaskCommentItem } from './task-comment-item';

export interface TaskCommentsProps {
    task: Task;
    viewerId: string;
    canComment: boolean;
}

/** The latest comments, newest first, and a box to write one (Ctrl/⌘ + Enter sends). */
export function TaskComments({ task, viewerId, canComment }: TaskCommentsProps): ReactElement {
    const { t } = useTranslation(['task', 'errors']);
    const message = useFieldMessage();
    const add = useAddTaskComment(task.id);
    const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
    const [errorCode, setErrorCode] = useState<ErrorCode | null>(null);
    const form = useForm<TaskCommentValues, unknown, TaskCommentOutput>({
        resolver: zodResolver(taskCommentSchema),
        mode: 'onSubmit',
        reValidateMode: 'onSubmit',
        defaultValues: { body: '' },
    });
    const submit = form.handleSubmit(async (values) => {
        setErrorCode(null);
        try {
            await add.mutateAsync({ body: values.body, idempotencyKey });
            form.reset({ body: '' });
            setIdempotencyKey(crypto.randomUUID());
        } catch (error) {
            if (!isApiError(error)) {
                throw error;
            }
            const detail = error.details.find((item) => item.field === 'body');
            if (detail) {
                form.setError('body', { type: 'server', message: detail.message }, { shouldFocus: true });
                return;
            }
            setErrorCode(error.code);
        }
    });

    return (
        <div className="flex flex-col gap-4">
            {canComment && (
                <form noValidate className="flex flex-col gap-2" onSubmit={(event) => void submit(event)}>
                    <TextField
                        {...form.register('body')}
                        multiline
                        minRows={2}
                        maxRows={6}
                        label={t('comments.label')}
                        error={Boolean(form.formState.errors.body)}
                        helperText={message(form.formState.errors.body, TASK_LIMITS.comment)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault();
                                void submit();
                            }
                        }}
                        slotProps={{ htmlInput: { maxLength: TASK_LIMITS.comment } }}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <FormHelperText role="alert" error className="m-0">
                            {errorCode ? t(`errors:${errorCode}`) : RESERVED_LINE}
                        </FormHelperText>
                        <Button type="submit" variant="outlined" size="small" loading={form.formState.isSubmitting}>
                            {t('comments.send')}
                        </Button>
                    </div>
                </form>
            )}
            {task.comments.length === 0 ? (
                <Typography variant="body2" color="textSecondary">
                    {t('comments.empty')}
                </Typography>
            ) : (
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                    {task.comments.map((comment) => (
                        <TaskCommentItem key={comment.id} taskId={task.id} comment={comment} viewerId={viewerId} />
                    ))}
                </ul>
            )}
            {task.commentCount > task.comments.length && (
                <Typography variant="caption" color="textSecondary">
                    {t('comments.more', { shown: task.comments.length, total: task.commentCount })}
                </Typography>
            )}
        </div>
    );
}
