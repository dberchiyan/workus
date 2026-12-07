import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { useForm } from 'react-hook-form';

import { isApiError } from '@/shared/api/api-error';
import type { ErrorCode } from '@/shared/types';

import { type TaskFormOutput, taskFormSchema, type TaskFormValues } from '../schemas';
import type { Task, TaskColumn } from '../types';
import { useCreateTask, useUpdateTask } from './use-task-mutations';

const valuesFor = (task: Task | undefined, column: TaskColumn): TaskFormValues => ({
    title: task?.title ?? '',
    column: task?.column ?? column,
    priority: task?.priority ?? 'MEDIUM',
    dueAt: task?.dueAt ?? '',
    assignees: (task?.assignees ?? []).map((person) => ({ ...person, subtitle: '' })),
    linkedEmployee: task?.linkedEmployee ?? null,
    description: task?.description ?? null,
});

const SERVER_FIELDS: Readonly<Record<string, keyof TaskFormValues>> = {
    title: 'title',
    priority: 'priority',
    dueAt: 'dueAt',
    assigneeIds: 'assignees',
    linkedEmployeeId: 'linkedEmployee',
    description: 'description',
};

const fieldsOf = (values: TaskFormOutput) => ({
    title: values.title,
    priority: values.priority,
    dueAt: values.dueAt === '' ? null : values.dueAt,
    assigneeIds: values.assignees.map((person) => person.id),
    linkedEmployeeId: values.linkedEmployee?.id ?? null,
    description: values.description,
});

/**
 * Create (no task) or edit a task. Create sends one Idempotency-Key per dialog opening, reused on
 * every retry (QRY-12); edit sends the version it read. Server field errors land on their fields.
 */
export const useTaskForm = (
    task: Task | undefined,
    column: TaskColumn,
    onSaved: (task: Task) => void,
): {
    form: UseFormReturn<TaskFormValues, unknown, TaskFormOutput>;
    submit: (event?: React.BaseSyntheticEvent) => Promise<void>;
    errorCode: ErrorCode | null;
} => {
    const create = useCreateTask();
    const update = useUpdateTask(task?.id ?? '');
    const [idempotencyKey] = useState(() => crypto.randomUUID());
    const [errorCode, setErrorCode] = useState<ErrorCode | null>(null);
    const form = useForm<TaskFormValues, unknown, TaskFormOutput>({
        resolver: zodResolver(taskFormSchema),
        mode: 'onSubmit',
        reValidateMode: 'onSubmit',
        defaultValues: valuesFor(task, column),
    });

    const submit = form.handleSubmit(async (values) => {
        setErrorCode(null);
        try {
            const saved = task
                ? await update.mutateAsync({ ...fieldsOf(values), version: task.version })
                : await create.mutateAsync({ body: { ...fieldsOf(values), column: values.column }, idempotencyKey });
            form.reset(valuesFor(saved, saved.column));
            onSaved(saved);
        } catch (error) {
            if (!isApiError(error)) {
                throw error;
            }
            const fieldErrors = error.details.flatMap((detail) => {
                const field = SERVER_FIELDS[detail.field.split('.')[0] ?? ''];
                return field ? [{ field, message: detail.message }] : [];
            });
            fieldErrors.forEach(({ field, message }, index) => {
                form.setError(field, { type: 'server', message }, { shouldFocus: index === 0 });
            });
            if (fieldErrors.length === 0) {
                setErrorCode(error.code);
            }
        }
    });

    return { form, submit, errorCode };
};
