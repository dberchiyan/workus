import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import type { ReactElement } from 'react';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Controller } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

import { PeoplePicker } from '@/shared/components/people-picker';
import { RichTextEditor } from '@/shared/components/rich-text-editor';

import { useFieldMessage } from '../hooks/use-field-message';
import { useAssigneeCandidates } from '../hooks/use-task-queries';
import { TASK_LIMITS, type TaskFormOutput, type TaskFormValues } from '../schemas';
import { TASK_COLUMNS, TASK_PRIORITIES } from '../types';
import { LinkedEmployeeField } from './linked-employee-field';

export interface TaskFormFieldsProps {
    form: UseFormReturn<TaskFormValues, unknown, TaskFormOutput>;
    showColumn: boolean;
}

/** Every field of a task; a new one also picks its column (an open task moves with the Column select). */
export function TaskFormFields({ form, showColumn }: TaskFormFieldsProps): ReactElement {
    const { t } = useTranslation('task');
    const message = useFieldMessage();
    const [search, setSearch] = useState('');
    const candidates = useAssigneeCandidates(search, true);
    const { register, control, formState } = form;
    const { errors } = formState;

    return (
        <div className="flex flex-col gap-1">
            <TextField
                {...register('title')}
                label={t('form.title')}
                required
                error={Boolean(errors.title)}
                helperText={message(errors.title, TASK_LIMITS.title)}
                slotProps={{ htmlInput: { maxLength: TASK_LIMITS.title } }}
            />
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                {showColumn && (
                    <Controller
                        control={control}
                        name="column"
                        render={({ field }) => (
                            <TextField {...field} select label={t('form.column')} helperText=" ">
                                {TASK_COLUMNS.map((column) => (
                                    <MenuItem key={column} value={column}>
                                        {t(`columns.${column}`)}
                                    </MenuItem>
                                ))}
                            </TextField>
                        )}
                    />
                )}
                <Controller
                    control={control}
                    name="priority"
                    render={({ field }) => (
                        <TextField {...field} select label={t('form.priority')} helperText=" ">
                            {TASK_PRIORITIES.map((priority) => (
                                <MenuItem key={priority} value={priority}>
                                    {t(`priority.${priority}`)}
                                </MenuItem>
                            ))}
                        </TextField>
                    )}
                />
                <TextField
                    {...register('dueAt')}
                    type="date"
                    label={t('form.dueAt')}
                    error={Boolean(errors.dueAt)}
                    helperText={message(errors.dueAt)}
                    slotProps={{ inputLabel: { shrink: true } }}
                />
            </div>
            <Controller
                control={control}
                name="assignees"
                render={({ field }) => (
                    <PeoplePicker
                        label={t('form.assignees')}
                        required
                        value={field.value}
                        onChange={field.onChange}
                        options={(candidates.data ?? []).map((person) => ({
                            ...person,
                            subtitle: person.positionTitle ?? t(`role.${person.role}`),
                        }))}
                        isLoading={candidates.isFetching}
                        onSearch={setSearch}
                        max={TASK_LIMITS.assignees}
                        error={Boolean(errors.assignees)}
                        helperText={message(errors.assignees, TASK_LIMITS.assignees)}
                        noOptionsText={t('filters.noOptions')}
                        loadingText={t('filters.loading')}
                    />
                )}
            />
            <Controller
                control={control}
                name="linkedEmployee"
                render={({ field }) => (
                    <LinkedEmployeeField
                        value={field.value}
                        onChange={field.onChange}
                        error={Boolean(errors.linkedEmployee)}
                        helperText={message(errors.linkedEmployee)}
                    />
                )}
            />
            <Controller
                control={control}
                name="description"
                render={({ field }) => (
                    <RichTextEditor
                        label={t('form.description')}
                        value={field.value}
                        onChange={field.onChange}
                        placeholder={t('form.descriptionPlaceholder')}
                        error={errors.description ? message({ message: errors.description.message }) : undefined}
                    />
                )}
            />
        </div>
    );
}
