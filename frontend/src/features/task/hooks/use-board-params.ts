import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';

import { TASK_PRIORITIES, type TaskBoardQuery, type TaskPriority } from '../types';

export interface BoardParams {
    isMine: boolean;
    assigneeId: string | undefined;
    linkedEmployeeId: string | undefined;
    priority: TaskPriority | undefined;
    isOverdue: boolean;
    task: string | undefined;
}

const urlSchema = z.object({
    mine: z.literal('true').optional().catch(undefined),
    assignee: z.uuid().optional().catch(undefined),
    linked: z.uuid().optional().catch(undefined),
    priority: z.enum(TASK_PRIORITIES).optional().catch(undefined),
    overdue: z.literal('true').optional().catch(undefined),
    task: z.uuid().optional().catch(undefined),
});

const URL_KEYS = {
    isMine: 'mine',
    assigneeId: 'assignee',
    linkedEmployeeId: 'linked',
    priority: 'priority',
    isOverdue: 'overdue',
    task: 'task',
} as const satisfies Record<keyof BoardParams, string>;

/** What the board query sends: the filters only (the open task is not a filter). */
export const toBoardQuery = (params: BoardParams): TaskBoardQuery => ({
    ...(params.isMine ? { mine: 'true' } : {}),
    ...(params.assigneeId ? { assigneeId: params.assigneeId } : {}),
    ...(params.linkedEmployeeId ? { linkedEmployeeId: params.linkedEmployeeId } : {}),
    ...(params.priority ? { priority: params.priority } : {}),
    ...(params.isOverdue ? { isOverdue: 'true' } : {}),
});

/**
 * Filters and the open task live in the URL (shareable; back closes the task and keeps the
 * filters). Opening or closing a task adds a history entry; a filter change replaces it.
 */
export const useBoardParams = (): {
    params: BoardParams;
    update: (changes: Partial<BoardParams>) => void;
    taskHref: (taskId: string) => string;
} => {
    const [searchParams, setSearchParams] = useSearchParams();
    const params = useMemo<BoardParams>(() => {
        const parsed = urlSchema.parse(Object.fromEntries(searchParams));
        return {
            isMine: parsed.mine === 'true',
            assigneeId: parsed.assignee,
            linkedEmployeeId: parsed.linked,
            priority: parsed.priority,
            isOverdue: parsed.overdue === 'true',
            task: parsed.task,
        };
    }, [searchParams]);

    const update = useCallback(
        (changes: Partial<BoardParams>) => {
            setSearchParams(
                (current) => {
                    const next = new URLSearchParams(current);
                    for (const [field, value] of Object.entries(changes)) {
                        const key = URL_KEYS[field as keyof BoardParams];
                        if (value === undefined || value === false) {
                            next.delete(key);
                        } else {
                            next.set(key, value === true ? 'true' : value);
                        }
                    }
                    return next;
                },
                { replace: !('task' in changes) },
            );
        },
        [setSearchParams],
    );

    const taskHref = useCallback(
        (taskId: string): string => {
            const next = new URLSearchParams(searchParams);
            next.set('task', taskId);
            return `?${next.toString()}`;
        },
        [searchParams],
    );

    return { params, update, taskHref };
};
