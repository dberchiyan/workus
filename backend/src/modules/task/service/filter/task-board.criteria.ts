import type { TaskPriority } from '../task-priority';

/** The board's filters plus who looks: a non-admin sees only tasks assigned or linked to them. */
export interface TaskBoardCriteria {
    viewerUserId: string;
    isViewerAdmin: boolean;
    assigneeUserId: string | undefined;
    linkedEmployeeId: string | undefined;
    priority: TaskPriority | undefined;
    isOverdue: boolean;
    today: Date;
    doneSince: Date;
}
