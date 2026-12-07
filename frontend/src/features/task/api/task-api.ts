import { apiClient } from '@/shared/api/client';

import type {
    AssigneeCandidate,
    CreateTaskBody,
    EmployeeOption,
    PlaceTaskBody,
    Task,
    TaskBoard,
    TaskBoardQuery,
    TaskCard,
    TaskCardPage,
    TaskComment,
    UpdateTaskBody,
} from '../types';

const BASE = '/api/v1/tasks';
const PICKER_SIZE = 20;

const taskUrl = (taskId: string): string => `${BASE}/${encodeURIComponent(taskId)}`;
const commentUrl = (taskId: string, commentId: string): string =>
    `${taskUrl(taskId)}/comments/${encodeURIComponent(commentId)}`;

export const taskApi = {
    board: async (query: TaskBoardQuery): Promise<TaskBoard> =>
        (await apiClient.get<TaskBoard>(BASE, { params: query })).data,
    assigned: async (): Promise<TaskCard[]> =>
        (await apiClient.get<{ content: TaskCard[] }>(`${BASE}/assigned`)).data.content,
    get: async (taskId: string): Promise<Task> => (await apiClient.get<Task>(taskUrl(taskId))).data,
    create: async (body: CreateTaskBody, idempotencyKey: string): Promise<Task> =>
        (await apiClient.post<Task>(BASE, body, { headers: { 'Idempotency-Key': idempotencyKey } })).data,
    update: async (taskId: string, body: UpdateTaskBody): Promise<Task> =>
        (await apiClient.put<Task>(taskUrl(taskId), body)).data,
    place: async (taskId: string, body: PlaceTaskBody): Promise<TaskCard> =>
        (await apiClient.put<TaskCard>(`${taskUrl(taskId)}/placement`, body)).data,
    remove: async (taskId: string): Promise<void> => {
        await apiClient.delete(taskUrl(taskId));
    },
    addComment: async (taskId: string, body: string, idempotencyKey: string): Promise<TaskComment> =>
        (
            await apiClient.post<TaskComment>(
                `${taskUrl(taskId)}/comments`,
                { body },
                { headers: { 'Idempotency-Key': idempotencyKey } },
            )
        ).data,
    editComment: async (taskId: string, commentId: string, body: string): Promise<TaskComment> =>
        (await apiClient.put<TaskComment>(commentUrl(taskId, commentId), { body })).data,
    removeComment: async (taskId: string, commentId: string): Promise<void> => {
        await apiClient.delete(commentUrl(taskId, commentId));
    },
    employeeTasks: async (employeeId: string, page: number, size: number): Promise<TaskCardPage> =>
        (
            await apiClient.get<TaskCardPage>(`/api/v1/employees/${encodeURIComponent(employeeId)}/tasks`, {
                params: { page, size },
            })
        ).data,
    assigneeCandidates: async (search: string): Promise<AssigneeCandidate[]> =>
        (
            await apiClient.get<{ content: AssigneeCandidate[] }>('/api/v1/task-assignee-candidates', {
                params: search ? { search } : {},
            })
        ).data.content,
    /** ARCH-13: the task feature searches employees itself, so it never imports `employee/core`. */
    employeeOptions: async (search: string): Promise<EmployeeOption[]> =>
        (
            await apiClient.get<{ content: EmployeeOption[] }>('/api/v1/employees', {
                params: { size: PICKER_SIZE, sort: 'name,asc', ...(search ? { search } : {}) },
            })
        ).data.content,
};
