import type { TaskBoardQuery } from '../types';

export const taskKeys = {
    all: ['tasks'] as const,
    boards: () => [...taskKeys.all, 'board'] as const,
    board: (query: TaskBoardQuery) => [...taskKeys.boards(), query] as const,
    detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
    assigned: () => [...taskKeys.all, 'assigned'] as const,
    employee: (employeeId: string, page: number) => [...taskKeys.all, 'employee', employeeId, page] as const,
    candidates: (search: string) => [...taskKeys.all, 'candidates', search] as const,
    employeeOptions: (search: string) => [...taskKeys.all, 'employee-options', search] as const,
};
