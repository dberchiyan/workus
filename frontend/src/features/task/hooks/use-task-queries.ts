import type { UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { taskApi } from '../api/task-api';
import type {
    AssigneeCandidate,
    EmployeeOption,
    Task,
    TaskBoard,
    TaskBoardQuery,
    TaskCard,
    TaskCardPage,
} from '../types';
import { taskKeys } from './query-keys';

const POLL_MS = 30_000;

export const EMPLOYEE_TASKS_PAGE_SIZE = 20;

/**
 * QRY-6: the board polls every 30 s while the tab is visible, so moves by others show up; it
 * pauses while a card is dragged or a task is open (a refetch must not move cards under the
 * pointer or reset what is being edited).
 */
export const useTaskBoard = (query: TaskBoardQuery, isPaused: boolean): UseQueryResult<TaskBoard> =>
    useQuery({
        queryKey: taskKeys.board(query),
        queryFn: () => taskApi.board(query),
        placeholderData: keepPreviousData,
        refetchInterval: isPaused ? false : POLL_MS,
        refetchIntervalInBackground: false,
    });

export const useTask = (taskId: string): UseQueryResult<Task> =>
    useQuery({ queryKey: taskKeys.detail(taskId), queryFn: () => taskApi.get(taskId) });

export const useAssignedTasks = (): UseQueryResult<TaskCard[]> =>
    useQuery({ queryKey: taskKeys.assigned(), queryFn: taskApi.assigned });

export const useEmployeeTasks = (employeeId: string, page: number): UseQueryResult<TaskCardPage> =>
    useQuery({
        queryKey: taskKeys.employee(employeeId, page),
        queryFn: () => taskApi.employeeTasks(employeeId, page, EMPLOYEE_TASKS_PAGE_SIZE),
        placeholderData: keepPreviousData,
    });

/** People a task can be given to, as the picker searches (only while it is shown). */
export const useAssigneeCandidates = (search: string, enabled: boolean): UseQueryResult<AssigneeCandidate[]> =>
    useQuery({
        queryKey: taskKeys.candidates(search),
        queryFn: () => taskApi.assigneeCandidates(search),
        enabled,
        placeholderData: keepPreviousData,
    });

/** Employees a task can be linked to, as the picker searches (only while it is shown). */
export const useEmployeeOptions = (search: string, enabled: boolean): UseQueryResult<EmployeeOption[]> =>
    useQuery({
        queryKey: taskKeys.employeeOptions(search),
        queryFn: () => taskApi.employeeOptions(search),
        enabled,
        placeholderData: keepPreviousData,
    });
