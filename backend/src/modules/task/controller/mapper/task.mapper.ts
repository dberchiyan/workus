import { readRichText } from '../../../../common/dto/rich-text';
import { isoDay } from '../../../../common/time/iso-day';
import type { AuditEvent } from '../../../audit/service/audit.types';
import { TASK_ACTIONS } from '../../../audit/service/audit-action';
import type { TaskCardRecord, TaskCommentRecord } from '../../repository/record/task.record';
import type { JobRun, TaskBoardColumn, TaskCard, TaskCardPage, TaskDetail } from '../../service/task.types';
import { isTaskColumn, TaskColumn } from '../../service/task-column';
import { isTaskPriority, TaskPriority } from '../../service/task-priority';
import type {
    AssignedTasksResponse,
    JobRunResponse,
    TaskBoardResponse,
    TaskCardPageResponse,
    TaskCardResponse,
    TaskCommentResponse,
    TaskResponse,
} from '../dto/task.response';

type TaskAction = (typeof TASK_ACTIONS)[number];
const isTaskAction = (action: string): action is TaskAction => (TASK_ACTIONS as readonly string[]).includes(action);

type CardFields = Pick<TaskResponse, keyof TaskCardResponse>;

const cardFields = (task: TaskCardRecord, isOverdue: boolean): CardFields => ({
    id: task.id,
    title: task.title,
    priority: isTaskPriority(task.priority) ? task.priority : TaskPriority.MEDIUM,
    dueAt: task.dueAt ? isoDay(task.dueAt) : null,
    isOverdue,
    column: isTaskColumn(task.boardColumn) ? task.boardColumn : TaskColumn.BACKLOG,
    assignees: task.assignees.map(({ user }) => user),
    linkedEmployee: task.linkedEmployee
        ? {
              id: task.linkedEmployee.id,
              firstName: task.linkedEmployee.user.firstName,
              lastName: task.linkedEmployee.user.lastName,
          }
        : null,
    commentCount: task._count.comments,
    version: task.version,
});

export const toTaskCardResponse = (card: TaskCard): TaskCardResponse => cardFields(card.task, card.isOverdue);

export const toTaskCommentResponse = (comment: TaskCommentRecord): TaskCommentResponse => ({
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt?.toISOString() ?? null,
    author: comment.author,
});

const historyOf = (events: AuditEvent[]): TaskResponse['history'] =>
    events.flatMap((event) =>
        isTaskAction(event.action)
            ? [
                  {
                      id: event.id,
                      action: event.action,
                      occurredAt: event.occurredAt.toISOString(),
                      actor: event.actor
                          ? { id: event.actor.id, firstName: event.actor.firstName, lastName: event.actor.lastName }
                          : null,
                      changes: event.changes,
                  },
              ]
            : [],
    );

export const toTaskResponse = (detail: TaskDetail): TaskResponse => ({
    ...cardFields(detail.task, detail.isOverdue),
    description: readRichText(detail.task.description),
    createdAt: detail.task.createdAt.toISOString(),
    creator: detail.task.creator,
    comments: detail.task.comments.map(toTaskCommentResponse),
    history: historyOf(detail.history.content),
    historyCount: detail.history.totalElements,
});

export const toTaskBoardResponse = (columns: TaskBoardColumn[]): TaskBoardResponse => ({
    columns: columns.map((column) => ({
        column: column.column,
        totalElements: column.totalElements,
        tasks: column.tasks.map(toTaskCardResponse),
    })),
});

export const toAssignedTasksResponse = (cards: TaskCard[]): AssignedTasksResponse => ({
    content: cards.map(toTaskCardResponse),
});

export const toTaskCardPageResponse = (page: TaskCardPage): TaskCardPageResponse => ({
    content: page.content.map(toTaskCardResponse),
    totalElements: page.totalElements,
});

export const toJobRunResponse = (run: JobRun): JobRunResponse => ({ isSkipped: run.isSkipped, count: run.count });
