import type { RichTextDoc } from '../../../common/dto/rich-text';
import type { AuditEvent } from '../../audit/service/audit.types';
import type { TaskCardRecord, TaskDetailRecord } from '../repository/record/task.record';
import type { TaskColumn } from './task-column';
import type { TaskPriority } from './task-priority';

export interface TaskFields {
    title: string;
    priority: TaskPriority;
    description: RichTextDoc | null;
    dueAt: Date | null;
    assigneeUserIds: string[];
    linkedEmployeeId: string | null;
}

export interface CreateTaskCommand extends TaskFields {
    column: TaskColumn;
}

export interface UpdateTaskCommand extends TaskFields {
    version: number;
}

export interface PlaceTaskCommand {
    column: TaskColumn;
    afterTaskId: string | null;
    beforeTaskId: string | null;
    version: number;
}

export interface TaskBoardFilter {
    isMine: boolean;
    assigneeUserId: string | undefined;
    linkedEmployeeId: string | undefined;
    priority: TaskPriority | undefined;
    isOverdue: boolean;
}

export interface TaskCard {
    task: TaskCardRecord;
    isOverdue: boolean;
}

export interface TaskBoardColumn {
    column: TaskColumn;
    totalElements: number;
    tasks: TaskCard[];
}

export interface TaskDetail {
    task: TaskDetailRecord;
    isOverdue: boolean;
    history: { content: AuditEvent[]; totalElements: number };
}

export interface TaskCardPage {
    content: TaskCard[];
    totalElements: number;
}

export interface JobRun {
    isSkipped: boolean;
    count: number;
}
