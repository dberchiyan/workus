import { lazyWithPreload } from '@/shared/lib/lazy-with-preload';

export const TaskBoardPage = lazyWithPreload(async () => ({
    default: (await import('./pages/task-board-page')).TaskBoardPage,
}));
export { EmployeeTasksTab } from './components/employee-tasks-tab';
export { MyTasks } from './components/my-tasks';
export { TaskPriorityChip } from './components/task-priority-chip';
export { formatDay as formatTaskDay } from './format';
export { isTaskColumn, isTaskPriority } from './types';
