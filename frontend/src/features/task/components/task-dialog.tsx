import CloseOutlined from '@mui/icons-material/CloseOutlined';
import Alert from '@mui/material/Alert';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Skeleton from '@mui/material/Skeleton';
import { useTheme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/shared/api/api-error';

import { useTask } from '../hooks/use-task-queries';
import type { Task, TaskColumn } from '../types';
import { ColumnSelect } from './column-select';
import { DeleteTaskDialog } from './delete-task-dialog';
import { TaskActivity } from './task-activity';
import { TaskEditForm } from './task-edit-form';
import { TaskReadView } from './task-read-view';

export interface TaskDialogProps {
    taskId: string;
    viewerId: string;
    isAdmin: boolean;
    isMoving: boolean;
    onMove: (task: Task, column: TaskColumn) => void;
    onClose: () => void;
}

/**
 * One task over the board (`?task=<id>`): admins edit it; its assignees move and comment;
 * comments and history on the side. Full-screen on phones; a deleted task reads "Task not found" —
 * also for an employee, whom the API answers 403 for a task that is gone or not theirs (SEC-5).
 */
export function TaskDialog({ taskId, viewerId, isAdmin, isMoving, onMove, onClose }: TaskDialogProps): ReactElement {
    const { t } = useTranslation('task');
    const theme = useTheme();
    const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
    const titleId = useId();
    const query = useTask(taskId);
    const task = query.data;
    const [isDeleting, setIsDeleting] = useState(false);
    const isAssignee = task?.assignees.some((person) => person.id === viewerId) ?? false;
    const errorCode = isApiError(query.error) ? query.error.code : null;
    const isNotShared = errorCode === 'FORBIDDEN';
    const isNotFound = errorCode === 'RESOURCE_NOT_FOUND' || isNotShared;

    return (
        <Dialog open onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="lg" aria-labelledby={titleId}>
            <DialogTitle id={titleId} component="div" className="flex items-start gap-3 pr-3">
                <Typography variant="h6" component="h2" className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {task?.title ?? (isNotFound ? t('dialog.notFound') : t('dialog.loading'))}
                </Typography>
                <IconButton aria-label={t('dialog.close')} onClick={onClose}>
                    <CloseOutlined aria-hidden />
                </IconButton>
            </DialogTitle>
            <DialogContent dividers>
                {task ? (
                    <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
                        <div className="flex min-w-0 flex-col gap-4">
                            <ColumnSelect
                                column={task.column}
                                disabled={isMoving || !(isAdmin || isAssignee)}
                                onMove={(column) => {
                                    onMove(task, column);
                                }}
                            />
                            {isAdmin ? (
                                <TaskEditForm
                                    key={task.id}
                                    task={task}
                                    onDelete={() => {
                                        setIsDeleting(true);
                                    }}
                                />
                            ) : (
                                <TaskReadView task={task} />
                            )}
                        </div>
                        <TaskActivity task={task} viewerId={viewerId} canComment={isAdmin || isAssignee} />
                    </div>
                ) : query.isError ? (
                    <Alert severity={isNotFound ? 'info' : 'error'}>
                        {isNotShared
                            ? t('dialog.notSharedText')
                            : isNotFound
                              ? t('dialog.notFoundText')
                              : t('dialog.error')}
                    </Alert>
                ) : (
                    <div className="flex flex-col gap-3" aria-busy="true">
                        <span className="sr-only">{t('dialog.loading')}</span>
                        <Skeleton variant="rounded" className="h-24" />
                        <Skeleton variant="rounded" className="h-48" />
                    </div>
                )}
            </DialogContent>
            {task && (
                <DeleteTaskDialog
                    task={task}
                    open={isDeleting}
                    onClose={() => {
                        setIsDeleting(false);
                    }}
                    onDeleted={onClose}
                />
            )}
        </Dialog>
    );
}
