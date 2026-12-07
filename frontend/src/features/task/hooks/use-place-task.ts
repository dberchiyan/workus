import type { UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '@/shared/api/api-error';

import { taskApi } from '../api/task-api';
import type { TaskBoard, TaskBoardQuery, TaskCard, TaskColumn } from '../types';
import { taskKeys } from './query-keys';

export interface Placement {
    card: TaskCard;
    column: TaskColumn;
    index: number;
    afterTaskId: string | null;
    beforeTaskId: string | null;
}

/** The board with the card taken out of its column and put at `index` of the target column. */
const moved = (board: TaskBoard, placement: Placement): TaskBoard => ({
    columns: board.columns.map((column) => {
        const isSource = column.tasks.some((task) => task.id === placement.card.id);
        const isTarget = column.column === placement.column;
        const tasks = column.tasks.filter((task) => task.id !== placement.card.id);
        if (isTarget) {
            tasks.splice(placement.index, 0, { ...placement.card, column: placement.column });
        }
        const totalElements = column.totalElements + (isTarget ? 1 : 0) - (isSource ? 1 : 0);
        return { ...column, tasks, totalElements };
    }),
});

const withCard = (board: TaskBoard, card: TaskCard): TaskBoard => ({
    columns: board.columns.map((column) => ({
        ...column,
        tasks: column.tasks.map((task) => (task.id === card.id ? card : task)),
    })),
});

/**
 * QRY-4: a move shows at once and rolls back on error; a 409 or 422 (someone moved cards
 * meanwhile) also refetches the board so the next move starts from what is there now.
 */
export const usePlaceTask = (
    query: TaskBoardQuery,
): UseMutationResult<TaskCard, ApiError, Placement, { previous: TaskBoard | undefined }> => {
    const queryClient = useQueryClient();
    const key = taskKeys.board(query);
    return useMutation<TaskCard, ApiError, Placement, { previous: TaskBoard | undefined }>({
        mutationFn: (placement) =>
            taskApi.place(placement.card.id, {
                column: placement.column,
                afterTaskId: placement.afterTaskId,
                beforeTaskId: placement.beforeTaskId,
                version: placement.card.version,
            }),
        onMutate: async (placement) => {
            await queryClient.cancelQueries({ queryKey: key });
            const previous = queryClient.getQueryData<TaskBoard>(key);
            if (previous) {
                queryClient.setQueryData<TaskBoard>(key, moved(previous, placement));
            }
            return { previous };
        },
        onError: (error, _placement, context) => {
            if (context?.previous) {
                queryClient.setQueryData(key, context.previous);
            }
            if (error.code === 'CONCURRENT_MODIFICATION' || error.code === 'BUSINESS_RULE_VIOLATION') {
                void queryClient.invalidateQueries({ queryKey: taskKeys.boards() });
            }
        },
        onSuccess: (card) => {
            queryClient.setQueryData<TaskBoard>(key, (board) => board && withCard(board, card));
            void queryClient.invalidateQueries({ queryKey: taskKeys.detail(card.id) });
            void queryClient.invalidateQueries({ queryKey: taskKeys.assigned() });
        },
    });
};
