import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { formatDateTime, fullName } from '../format';
import type { TaskChange, TaskColumn, TaskHistoryEntry } from '../types';
import { isTaskColumn } from '../types';

const ACTIONS = {
    'task.created': 'created',
    'task.updated': 'updated',
    'task.moved': 'moved',
    'task.deleted': 'deleted',
} as const satisfies Record<TaskHistoryEntry['action'], string>;

const TASK_FIELDS = ['title', 'priority', 'dueAt', 'assignees', 'linkedEmployee', 'description'] as const;
type TaskField = (typeof TASK_FIELDS)[number];
const isTaskField = (field: string): field is TaskField => (TASK_FIELDS as readonly string[]).includes(field);

const columnOf = (change: TaskChange | undefined): TaskColumn | undefined =>
    change?.to?.kind === 'taskColumn' && isTaskColumn(change.to.column) ? change.to.column : undefined;

/** What happened to the task, newest first: who, when, what (moves name the column). */
export function TaskHistory({ history, total }: { history: TaskHistoryEntry[]; total: number }): ReactElement {
    const { t, i18n } = useTranslation('task');
    const describe = (entry: TaskHistoryEntry): string => {
        const actor = entry.actor ? fullName(entry.actor) : t('history.system');
        const action = ACTIONS[entry.action];
        if (action === 'moved') {
            const column = columnOf(entry.changes.find((change) => change.field === 'column'));
            return column
                ? t('history.movedTo', { actor, column: t(`columns.${column}`) })
                : t('history.reordered', { actor });
        }
        if (action === 'updated') {
            const fields = entry.changes.flatMap((change) =>
                isTaskField(change.field) ? [t(`history.fields.${change.field}`)] : [],
            );
            const list = new Intl.ListFormat(i18n.language, { style: 'long', type: 'conjunction' }).format(fields);
            return t('history.updatedFields', { actor, fields: list });
        }
        return t(`history.${action}`, { actor });
    };

    return (
        <div className="flex flex-col gap-2">
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
                {history.map((entry) => (
                    <li key={entry.id} className="flex flex-col">
                        <Typography variant="body2">{describe(entry)}</Typography>
                        <Typography variant="caption" color="textSecondary" className="app-tabular">
                            <time dateTime={entry.occurredAt}>{formatDateTime(entry.occurredAt, i18n.language)}</time>
                        </Typography>
                    </li>
                ))}
            </ol>
            {total > history.length && (
                <Typography variant="caption" color="textSecondary">
                    {t('history.more', { shown: history.length, total })}
                </Typography>
            )}
        </div>
    );
}
