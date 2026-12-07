import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/shared/api/api-error';
import { InitialsAvatar } from '@/shared/components/initials-avatar';

import { formatDateTime, fullName } from '../format';
import { useDeleteTaskComment, useEditTaskComment } from '../hooks/use-task-mutations';
import { TASK_LIMITS } from '../schemas';
import type { TaskComment } from '../types';
import { DeleteCommentDialog } from './delete-comment-dialog';

export interface TaskCommentItemProps {
    taskId: string;
    comment: TaskComment;
    viewerId: string;
}

/** One comment; its author edits it in place or deletes it after a confirmation. */
export function TaskCommentItem({ taskId, comment, viewerId }: TaskCommentItemProps): ReactElement {
    const { t, i18n } = useTranslation(['task', 'errors', 'validation']);
    const isOwn = comment.author.id === viewerId;
    const edit = useEditTaskComment(taskId);
    const remove = useDeleteTaskComment(taskId);
    const [draft, setDraft] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isConfirming, setIsConfirming] = useState(false);

    const failure = (caught: unknown): string => {
        if (!isApiError(caught)) {
            throw caught;
        }
        return caught.details.find((item) => item.field === 'body')?.message ?? t(`errors:${caught.code}`);
    };
    const save = async (body: string): Promise<void> => {
        if (body.length === 0) {
            setError(t('validation:taskComment.required'));
            return;
        }
        try {
            await edit.mutateAsync({ commentId: comment.id, body });
            setDraft(null);
        } catch (caught) {
            setError(failure(caught));
        }
    };

    return (
        <li className="flex gap-3">
            <InitialsAvatar
                id={comment.author.id}
                firstName={comment.author.firstName}
                lastName={comment.author.lastName}
                size="sm"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg bg-background px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                    <Typography variant="subtitle2" component="span">
                        {fullName(comment.author)}
                    </Typography>
                    <span className="flex items-center gap-1">
                        <Typography variant="caption" color="textSecondary" className="app-tabular">
                            <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt, i18n.language)}</time>
                            {comment.editedAt && ` · ${t('comments.edited')}`}
                        </Typography>
                        {isOwn && draft === null && (
                            <>
                                <IconButton
                                    size="small"
                                    aria-label={t('comments.edit')}
                                    onClick={() => {
                                        setError(null);
                                        setDraft(comment.body);
                                    }}
                                >
                                    <EditOutlined fontSize="small" />
                                </IconButton>
                                <IconButton
                                    size="small"
                                    aria-label={t('comments.delete')}
                                    onClick={() => {
                                        setIsConfirming(true);
                                    }}
                                >
                                    <DeleteOutlineOutlined fontSize="small" />
                                </IconButton>
                            </>
                        )}
                    </span>
                </div>
                {draft === null ? (
                    <Typography variant="body2" className="[overflow-wrap:anywhere] whitespace-pre-line">
                        {comment.body}
                    </Typography>
                ) : (
                    <form
                        noValidate
                        className="flex flex-col gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void save(draft.trim());
                        }}
                    >
                        <TextField
                            // eslint-disable-next-line jsx-a11y/no-autofocus -- A11Y-3: focus moves into the field the author asked to edit
                            autoFocus
                            value={draft}
                            onChange={(event) => {
                                setDraft(event.target.value);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                    setDraft(null);
                                }
                            }}
                            multiline
                            minRows={2}
                            size="small"
                            label={t('comments.editLabel')}
                            error={error !== null}
                            helperText={error ?? ' '}
                            slotProps={{ htmlInput: { maxLength: TASK_LIMITS.comment } }}
                        />
                        <span className="flex justify-end gap-2">
                            <Button
                                size="small"
                                onClick={() => {
                                    setDraft(null);
                                }}
                                disabled={edit.isPending}
                            >
                                {t('comments.cancel')}
                            </Button>
                            <Button type="submit" size="small" variant="contained" loading={edit.isPending}>
                                {t('comments.save')}
                            </Button>
                        </span>
                    </form>
                )}
            </div>
            <DeleteCommentDialog
                open={isConfirming}
                isPending={remove.isPending}
                error={remove.error ? t(`errors:${remove.error.code}`) : null}
                onClose={() => {
                    setIsConfirming(false);
                }}
                onConfirm={() => {
                    remove.mutate(comment.id);
                }}
            />
        </li>
    );
}
