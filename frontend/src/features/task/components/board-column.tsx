import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import Typography from '@mui/material/Typography';
import type { ReactElement } from 'react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/lib/cn';

import type { TaskCard, TaskColumn } from '../types';
import { QuickAdd } from './quick-add';
import { SortableTaskCard } from './sortable-task-card';

/** A dot per column, so the lanes read at a glance; the name always says it in words. */
const COLUMN_DOT: Record<TaskColumn, string> = {
    BACKLOG: 'bg-status-neutral-dot',
    UP_NEXT: 'bg-status-info-dot',
    IN_PROGRESS: 'bg-status-warning-dot',
    REVIEW: 'bg-primary',
    DONE: 'bg-status-success-dot',
};

export interface BoardColumnProps {
    column: TaskColumn;
    ids: string[];
    cards: ReadonlyMap<string, TaskCard>;
    total: number;
    loaded: number;
    canMove: (task: TaskCard) => boolean;
    taskHref: (taskId: string) => string;
    creatorId: string | undefined;
}

/** One column: its name and count, quick add (admins), its cards; the whole column takes a drop. */
export function BoardColumn({
    column,
    ids,
    cards,
    total,
    loaded,
    canMove,
    taskHref,
    creatorId,
}: BoardColumnProps): ReactElement {
    const { t, i18n } = useTranslation('task');
    const headingId = useId();
    const { setNodeRef, isOver } = useDroppable({ id: column });
    const label = t(`columns.${column}`);
    const shown = ids.flatMap((id) => cards.get(id) ?? []);
    const number = (value: number): string => new Intl.NumberFormat(i18n.language).format(value);

    return (
        <section
            aria-labelledby={headingId}
            className="flex w-72 shrink-0 grow snap-start flex-col gap-2 rounded-lg bg-badge-neutral-background/50 p-2"
        >
            <div className="flex items-center gap-2 px-2 pt-1.5 pb-1">
                <span aria-hidden className={cn('size-2 shrink-0 rounded-full', COLUMN_DOT[column])} />
                <Typography id={headingId} variant="subtitle2" component="h2">
                    {label}
                </Typography>
                <Typography
                    variant="caption"
                    component="span"
                    className="app-tabular rounded-full bg-badge-neutral-background px-2 text-badge-neutral-text"
                >
                    <span aria-hidden>{number(total)}</span>
                    <span className="sr-only">{t('column.count', { count: total, formatted: number(total) })}</span>
                </Typography>
            </div>
            {creatorId && <QuickAdd column={column} columnLabel={label} creatorId={creatorId} />}
            <div
                ref={setNodeRef}
                className={cn(
                    'flex min-h-24 flex-1 flex-col gap-2 rounded-md outline-2 -outline-offset-2 outline-transparent transition-[background-color,outline-color]',
                    isOver && 'bg-primary/5 outline-primary/40 outline-dashed',
                )}
            >
                <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                    <ul aria-labelledby={headingId} className="m-0 flex flex-col gap-2 p-0">
                        {shown.map((task) => (
                            <SortableTaskCard
                                key={task.id}
                                task={task}
                                href={taskHref(task.id)}
                                canMove={canMove(task)}
                            />
                        ))}
                    </ul>
                </SortableContext>
                {shown.length === 0 && (
                    <Typography
                        variant="body2"
                        color="textSecondary"
                        className="rounded-md border border-dashed border-divider px-2 py-6 text-center"
                    >
                        {t('column.empty')}
                    </Typography>
                )}
            </div>
            {total > loaded && (
                <Typography variant="caption" color="textSecondary" className="px-2">
                    {t('column.more', { shown: number(loaded), total: number(total) })}
                </Typography>
            )}
            {column === 'DONE' && (
                <Typography variant="caption" color="textSecondary" className="px-2 pb-1">
                    {t('column.doneWindow')}
                </Typography>
            )}
        </section>
    );
}
