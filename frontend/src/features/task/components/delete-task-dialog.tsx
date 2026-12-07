import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useDeleteTask } from '../hooks/use-task-mutations';
import type { Task } from '../types';

export interface DeleteTaskDialogProps {
    task: Task;
    open: boolean;
    onClose: () => void;
    onDeleted: () => void;
}

/** FORM-5: asks first, names the task and what goes with it; Cancel has the focus. */
export function DeleteTaskDialog({ task, open, onClose, onDeleted }: DeleteTaskDialogProps): ReactElement {
    const { t } = useTranslation(['task', 'errors']);
    const titleId = useId();
    const cancelRef = useRef<HTMLButtonElement>(null);
    const remove = useDeleteTask(task.id);

    return (
        <Dialog
            open={open}
            onClose={() => {
                if (!remove.isPending) {
                    onClose();
                }
            }}
            maxWidth="xs"
            fullWidth
            aria-labelledby={titleId}
            slotProps={{ transition: { onEntered: () => cancelRef.current?.focus() } }}
        >
            <DialogTitle id={titleId}>{t('delete.title', { title: task.title })}</DialogTitle>
            <DialogContent>
                <DialogContentText>{t('delete.text', { count: task.commentCount })}</DialogContentText>
                {remove.error && (
                    <Typography role="alert" variant="body2" color="error" className="mt-2">
                        {t(`errors:${remove.error.code}`)}
                    </Typography>
                )}
            </DialogContent>
            <DialogActions className="px-4 py-3 sm:px-6">
                <Button ref={cancelRef} onClick={onClose} disabled={remove.isPending}>
                    {t('delete.cancel')}
                </Button>
                <Button
                    variant="contained"
                    color="error"
                    loading={remove.isPending}
                    onClick={() => {
                        remove.mutate(undefined, { onSuccess: onDeleted });
                    }}
                >
                    {t('delete.confirm')}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
