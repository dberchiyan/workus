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

export interface DeleteCommentDialogProps {
    open: boolean;
    isPending: boolean;
    error: string | null;
    onClose: () => void;
    onConfirm: () => void;
}

/** Deleting a comment cannot be undone, so it asks first with "Keep" focused. */
export function DeleteCommentDialog({
    open,
    isPending,
    error,
    onClose,
    onConfirm,
}: DeleteCommentDialogProps): ReactElement {
    const { t } = useTranslation('task');
    const titleId = useId();
    const keepRef = useRef<HTMLButtonElement>(null);
    return (
        <Dialog
            open={open}
            onClose={() => {
                if (!isPending) {
                    onClose();
                }
            }}
            maxWidth="xs"
            fullWidth
            aria-labelledby={titleId}
            slotProps={{ transition: { onEntered: () => keepRef.current?.focus() } }}
        >
            <DialogTitle id={titleId}>{t('comments.deleteTitle')}</DialogTitle>
            <DialogContent>
                <DialogContentText>{t('comments.deleteText')}</DialogContentText>
                {error && (
                    <Typography role="alert" variant="body2" color="error" className="mt-2">
                        {error}
                    </Typography>
                )}
            </DialogContent>
            <DialogActions className="px-4 py-3 sm:px-6">
                <Button ref={keepRef} onClick={onClose} disabled={isPending}>
                    {t('comments.keep')}
                </Button>
                <Button variant="contained" color="error" loading={isPending} onClick={onConfirm}>
                    {t('comments.deleteConfirm')}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
