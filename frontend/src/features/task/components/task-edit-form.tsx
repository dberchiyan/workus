import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RESERVED_LINE } from '../hooks/use-field-message';
import { useTaskForm } from '../hooks/use-task-form';
import type { Task } from '../types';
import { TaskFormFields } from './task-form-fields';

export interface TaskEditFormProps {
    task: Task;
    onDelete: () => void;
}

/** Admins edit every field in place; Save sends the version read (someone else's save meanwhile → "reload"). */
export function TaskEditForm({ task, onDelete }: TaskEditFormProps): ReactElement {
    const { t } = useTranslation(['task', 'errors']);
    const [isSaved, setIsSaved] = useState(false);
    const { form, submit, errorCode } = useTaskForm(task, task.column, () => {
        setIsSaved(true);
    });
    const { isSubmitting, isDirty } = form.formState;

    return (
        <form
            noValidate
            className="flex flex-col gap-2"
            onSubmit={(event) => void submit(event)}
            onChange={() => {
                setIsSaved(false);
            }}
        >
            <TaskFormFields form={form} showColumn={false} />
            <FormHelperText role="alert" error={errorCode !== null} className="m-0">
                {errorCode ? t(`errors:${errorCode}`) : isSaved && !isDirty ? t('dialog.saved') : RESERVED_LINE}
            </FormHelperText>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Button color="error" onClick={onDelete} disabled={isSubmitting}>
                    {t('dialog.delete')}
                </Button>
                <Button type="submit" variant="contained" loading={isSubmitting} disabled={!isDirty}>
                    {t('dialog.save')}
                </Button>
            </div>
        </form>
    );
}
