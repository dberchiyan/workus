import Typography from '@mui/material/Typography';
import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { RichTextView } from '@/shared/components/rich-text-view';

import { fullName } from '../format';
import type { Task } from '../types';
import { TaskAssignees } from './task-assignees';
import { TaskDue } from './task-due';
import { TaskPriorityChip } from './task-priority-chip';

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
    return (
        <div className="flex flex-col gap-1">
            <Typography variant="caption" color="textSecondary" component="dt">
                {label}
            </Typography>
            <dd className="m-0">{children}</dd>
        </div>
    );
}

/** What an employee sees of a task: its facts and description (admins edit them instead). */
export function TaskReadView({ task }: { task: Task }): ReactElement {
    const { t } = useTranslation('task');
    return (
        <div className="flex flex-col gap-4">
            <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Fact label={t('form.priority')}>
                    <TaskPriorityChip priority={task.priority} />
                </Fact>
                <Fact label={t('form.dueAt')}>
                    {task.dueAt ? (
                        <TaskDue dueAt={task.dueAt} isOverdue={task.isOverdue} />
                    ) : (
                        <Typography variant="body2">{t('dialog.noDueDate')}</Typography>
                    )}
                </Fact>
                <Fact label={t('form.assignees')}>
                    <TaskAssignees people={task.assignees} />
                    <Typography variant="body2">{task.assignees.map(fullName).join(', ')}</Typography>
                </Fact>
                <Fact label={t('form.linkedEmployee')}>
                    <Typography variant="body2">
                        {task.linkedEmployee ? fullName(task.linkedEmployee) : t('dialog.noLinkedEmployee')}
                    </Typography>
                </Fact>
                <Fact label={t('dialog.creator')}>
                    <Typography variant="body2">{fullName(task.creator)}</Typography>
                </Fact>
            </dl>
            <section className="flex flex-col gap-2">
                <Typography variant="overline" component="h3" color="textSecondary">
                    {t('form.description')}
                </Typography>
                {task.description ? (
                    <RichTextView key={task.version} value={task.description} />
                ) : (
                    <Typography variant="body2" color="textSecondary">
                        {t('dialog.noDescription')}
                    </Typography>
                )}
            </section>
        </div>
    );
}
