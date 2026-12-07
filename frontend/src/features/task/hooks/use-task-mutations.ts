import type { UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '@/shared/api/api-error';

import { taskApi } from '../api/task-api';
import type { CreateTaskBody, Task, TaskComment, UpdateTaskBody } from '../types';
import { taskKeys } from './query-keys';

/** A change to a task changes the board, the dashboard's "My tasks" and profile tabs. */
const useRefreshLists = (): (() => void) => {
    const queryClient = useQueryClient();
    return () => {
        void queryClient.invalidateQueries({ queryKey: taskKeys.boards() });
        void queryClient.invalidateQueries({ queryKey: taskKeys.assigned() });
        void queryClient.invalidateQueries({ queryKey: [...taskKeys.all, 'employee'] });
    };
};

export const useCreateTask = (): UseMutationResult<
    Task,
    ApiError,
    { body: CreateTaskBody; idempotencyKey: string }
> => {
    const queryClient = useQueryClient();
    const refresh = useRefreshLists();
    return useMutation<Task, ApiError, { body: CreateTaskBody; idempotencyKey: string }>({
        mutationFn: ({ body, idempotencyKey }) => taskApi.create(body, idempotencyKey),
        onSuccess: (task) => {
            queryClient.setQueryData(taskKeys.detail(task.id), task);
            refresh();
        },
    });
};

/** QRY-4: a stale version (409) refetches the task, so the next save starts from what is there now. */
export const useUpdateTask = (taskId: string): UseMutationResult<Task, ApiError, UpdateTaskBody> => {
    const queryClient = useQueryClient();
    const refresh = useRefreshLists();
    return useMutation<Task, ApiError, UpdateTaskBody>({
        mutationFn: (body) => taskApi.update(taskId, body),
        onSuccess: (task) => {
            queryClient.setQueryData(taskKeys.detail(task.id), task);
            refresh();
        },
        onError: (error) => {
            if (error.code === 'CONCURRENT_MODIFICATION') {
                void queryClient.invalidateQueries({ queryKey: taskKeys.detail(taskId) });
            }
        },
    });
};

/**
 * Irreversible, so never optimistic: the card leaves the board once the server confirms. The open
 * task is only marked stale (not refetched while its dialog closes); opened again, it reads "not found".
 */
export const useDeleteTask = (taskId: string): UseMutationResult<unknown, ApiError, void> => {
    const queryClient = useQueryClient();
    const refresh = useRefreshLists();
    return useMutation<unknown, ApiError>({
        mutationFn: () => taskApi.remove(taskId),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: taskKeys.detail(taskId), refetchType: 'none' });
            refresh();
        },
    });
};

const useCommentCache = (taskId: string) => {
    const queryClient = useQueryClient();
    return (change: (comments: TaskComment[]) => TaskComment[], countDelta: number): void => {
        queryClient.setQueryData<Task>(
            taskKeys.detail(taskId),
            (task) =>
                task && { ...task, comments: change(task.comments), commentCount: task.commentCount + countDelta },
        );
        void queryClient.invalidateQueries({ queryKey: taskKeys.boards() });
    };
};

export const useAddTaskComment = (
    taskId: string,
): UseMutationResult<TaskComment, ApiError, { body: string; idempotencyKey: string }> => {
    const update = useCommentCache(taskId);
    return useMutation<TaskComment, ApiError, { body: string; idempotencyKey: string }>({
        mutationFn: ({ body, idempotencyKey }) => taskApi.addComment(taskId, body, idempotencyKey),
        onSuccess: (comment) => {
            update((comments) => [comment, ...comments], 1);
        },
    });
};

export const useEditTaskComment = (
    taskId: string,
): UseMutationResult<TaskComment, ApiError, { commentId: string; body: string }> => {
    const update = useCommentCache(taskId);
    return useMutation<TaskComment, ApiError, { commentId: string; body: string }>({
        mutationFn: ({ commentId, body }) => taskApi.editComment(taskId, commentId, body),
        onSuccess: (comment) => {
            update((comments) => comments.map((item) => (item.id === comment.id ? comment : item)), 0);
        },
    });
};

export const useDeleteTaskComment = (taskId: string): UseMutationResult<unknown, ApiError, string> => {
    const update = useCommentCache(taskId);
    return useMutation<unknown, ApiError, string>({
        mutationFn: (commentId) => taskApi.removeComment(taskId, commentId),
        onSuccess: (_result, commentId) => {
            update((comments) => comments.filter((item) => item.id !== commentId), -1);
        },
    });
};
