import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormHelperText from '@mui/material/FormHelperText';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { ReactElement } from 'react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { RESERVED_LINE } from '../hooks/use-field-message';
import { useTaskForm } from '../hooks/use-task-form';
import type { Task } from '../types';
import { TaskFormFields } from './task-form-fields';

export interface CreateTaskDialogProps {
    open: boolean;
    onClose: () => void;
    onCreated: (task: Task) => void;
}

/** A new task with every field; full-screen on phones (RESP-4). Remounted on each opening (one key per opening). */
export function CreateTaskDialog({ open, onClose, onCreated }: CreateTaskDialogProps): ReactElement {
    const { t } = useTranslation(['task', 'errors']);
    const theme = useTheme();
    const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
    const titleId = useId();
    const { form, submit, errorCode } = useTaskForm(undefined, 'BACKLOG', onCreated);
    const { isSubmitting } = form.formState;

    return (
        <Dialog open={open} onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="sm" aria-labelledby={titleId}>
            <form noValidate className="contents" onSubmit={(event) => void submit(event)}>
                <DialogTitle id={titleId}>{t('create.title')}</DialogTitle>
                <DialogContent dividers>
                    <TaskFormFields form={form} showColumn />
                </DialogContent>
                <DialogActions className="flex-wrap gap-2 px-4 py-3 sm:px-6">
                    <FormHelperText role="alert" error className="m-0 mr-auto">
                        {errorCode ? t(`errors:${errorCode}`) : RESERVED_LINE}
                    </FormHelperText>
                    <Button onClick={onClose} disabled={isSubmitting}>
                        {t('create.cancel')}
                    </Button>
                    <Button type="submit" variant="contained" loading={isSubmitting}>
                        {t('create.submit')}
                    </Button>
                </DialogActions>
            </form>
        </Dialog>
    );
}
