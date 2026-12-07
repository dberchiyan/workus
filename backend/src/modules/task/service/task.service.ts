import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';

import type { Pageable } from '../../../common/dto/pageable';
import { isEmptyRichText } from '../../../common/dto/rich-text';
import {
    BusinessRuleException,
    ConcurrentModificationException,
    ResourceNotFoundException,
} from '../../../common/exception/api.exception';
import { classifyPrismaError, PrismaErrorKind } from '../../../common/persistence/prisma-error';
import { todayUtc } from '../../../common/time/today-utc';
import { DAY_MS } from '../../../common/time/units';
import { AuditService } from '../../audit/service/audit.service';
import { AuditAction, AuditTargetType } from '../../audit/service/audit-action';
import { isSameJson } from '../../audit/service/audit-change';
import { EmployeeService } from '../../employee/core/service/employee.service';
import type { TaskStateRecord } from '../repository/record/task.record';
import { type TaskPlacement, TaskRepository } from '../repository/task.repository';
import type {
    CreateTaskCommand,
    TaskBoardColumn,
    TaskBoardFilter,
    TaskCard,
    TaskCardPage,
    TaskDetail,
    TaskFields,
    UpdateTaskCommand,
} from './task.types';
import { taskCreatedChanges, taskDeletedChanges, taskUpdatedChanges } from './task-audit';
import { MAX_ASSIGNED_TASKS, MAX_TASK_HISTORY } from './task-bounds';
import { isOverdueOn, toTaskCard } from './task-card';
import { TASK_COLUMNS } from './task-column';
import { TaskNotifier } from './task-notifier';
import { TaskPlacementService } from './task-placement.service';
import type { TaskSortField } from './task-sort';

/** Decision (2026-12-06): Done shows only tasks moved into Done in the last 30 days. */
const DONE_VISIBLE_DAYS = 30;

export interface TaskViewer {
    userId: string;
    isAdmin: boolean;
}

const isUnchanged = (before: TaskStateRecord, fields: TaskFields): boolean =>
    before.title === fields.title &&
    before.priority === fields.priority &&
    (before.dueAt?.getTime() ?? null) === (fields.dueAt?.getTime() ?? null) &&
    (before.linkedEmployee?.id ?? null) === fields.linkedEmployeeId &&
    isSameJson(before.description ?? null, fields.description) &&
    isSameJson(before.assignees.map(({ user }) => user.id).toSorted(), [...new Set(fields.assigneeUserIds)].toSorted());

/**
 * The company's task board. Admins and owners create, edit and delete; assignees move and comment
 * (policies decide who may act); every change is audited in its transaction (DATA-31).
 */
@Injectable()
export class TaskService {
    constructor(
        private readonly taskRepository: TaskRepository,
        private readonly placementService: TaskPlacementService,
        private readonly employeeService: EmployeeService,
        private readonly auditService: AuditService,
        private readonly notifier: TaskNotifier,
    ) {}

    /** SEC-6: the viewer's scope is part of the query; each column at most MAX_CARDS_PER_COLUMN cards. */
    async findBoard(organisationId: string, viewer: TaskViewer, filter: TaskBoardFilter): Promise<TaskBoardColumn[]> {
        const today = todayUtc();
        const rows = await this.taskRepository.findBoardRows(organisationId, {
            viewerUserId: viewer.userId,
            isViewerAdmin: viewer.isAdmin,
            assigneeUserId: filter.isMine ? viewer.userId : filter.assigneeUserId,
            linkedEmployeeId: filter.linkedEmployeeId,
            priority: filter.priority,
            isOverdue: filter.isOverdue,
            today,
            doneSince: new Date(today.getTime() - DONE_VISIBLE_DAYS * DAY_MS),
        });
        const cards =
            rows.length > 0
                ? await this.taskRepository.findCardsByIds(
                      organisationId,
                      rows.map((row) => row.id),
                  )
                : [];
        const totals = new Map(rows.map((row) => [row.column, row.total]));
        return TASK_COLUMNS.map((column) => ({
            column,
            totalElements: totals.get(column) ?? 0,
            tasks: cards.filter((card) => card.boardColumn === column).map((card) => toTaskCard(card, today)),
        }));
    }

    async findOne(organisationId: string, taskId: string): Promise<TaskDetail> {
        const [task, history] = await Promise.all([
            this.taskRepository.findDetail(organisationId, taskId),
            this.auditService.findLatestByTarget(organisationId, AuditTargetType.TASK, taskId, MAX_TASK_HISTORY),
        ]);
        if (!task) {
            throw new ResourceNotFoundException();
        }
        return { task, isOverdue: isOverdueOn(task, todayUtc()), history };
    }

    /**
     * A new card goes to the top of its column; its assignees hear of it (never the creator). Two
     * creates into the top of one column at once compute the same rank: the loser gets 409.
     */
    @Transactional()
    async create(organisationId: string, command: CreateTaskCommand, actorId: string): Promise<TaskDetail> {
        const fields = await this.checkedFields(organisationId, command);
        const placement = await this.placementService.topOf(organisationId, command.column);
        const taskId = await this.insert(organisationId, fields, placement, actorId);
        const created = await this.requireState(organisationId, taskId);
        await this.auditService.record({
            action: AuditAction.TASK_CREATED,
            employeeId: null,
            target: { type: AuditTargetType.TASK, id: taskId, label: created.title },
            changes: taskCreatedChanges(created),
        });
        await this.notifier.notifyAssigned(organisationId, taskId, fields.assigneeUserIds, actorId);
        return this.findOne(organisationId, taskId);
    }

    /** DATA-17: no change → no write, no event, no notice; new assignees hear of it. */
    @Transactional()
    async update(
        organisationId: string,
        taskId: string,
        command: UpdateTaskCommand,
        actorId: string,
    ): Promise<TaskDetail> {
        const before = await this.requireState(organisationId, taskId);
        const fields = await this.checkedFields(organisationId, command);
        if (isUnchanged(before, fields)) {
            return this.findOne(organisationId, taskId);
        }
        const beforeAssignees = before.assignees.map(({ user }) => user.id);
        const isAssigneesChanged = !isSameJson(beforeAssignees.toSorted(), fields.assigneeUserIds.toSorted());
        if (
            !(await this.taskRepository.update(
                organisationId,
                taskId,
                command.version,
                fields,
                isAssigneesChanged ? fields.assigneeUserIds : undefined,
                actorId,
            ))
        ) {
            throw new ConcurrentModificationException();
        }
        const after = await this.requireState(organisationId, taskId);
        await this.auditService.record({
            action: AuditAction.TASK_UPDATED,
            employeeId: null,
            target: { type: AuditTargetType.TASK, id: taskId, label: after.title },
            changes: taskUpdatedChanges(before, after),
        });
        await this.notifier.notifyAssigned(
            organisationId,
            taskId,
            fields.assigneeUserIds.filter((userId) => !beforeAssignees.includes(userId)),
            actorId,
        );
        return this.findOne(organisationId, taskId);
    }

    /** The comments and assignees go with the task; its history stays. */
    @Transactional()
    async remove(organisationId: string, taskId: string): Promise<void> {
        const task = await this.requireState(organisationId, taskId);
        if (!(await this.taskRepository.delete(organisationId, taskId))) {
            throw new ResourceNotFoundException();
        }
        await this.auditService.record({
            action: AuditAction.TASK_DELETED,
            employeeId: null,
            target: { type: AuditTargetType.TASK, id: taskId, label: task.title },
            changes: taskDeletedChanges(task),
        });
    }

    /** The caller's open tasks, nearest due day first (dashboard "My tasks"). */
    async findAssigned(organisationId: string, userId: string): Promise<TaskCard[]> {
        const today = todayUtc();
        const tasks = await this.taskRepository.findAssigned(organisationId, userId, MAX_ASSIGNED_TASKS);
        return tasks.map((task) => toTaskCard(task, today));
    }

    /** Tasks linked to an employee (profile → Tasks); 404 for an unknown employee. */
    async findForEmployee(
        organisationId: string,
        employeeId: string,
        pageable: Pageable<TaskSortField>,
    ): Promise<TaskCardPage> {
        if (!(await this.employeeService.exists(organisationId, employeeId))) {
            throw new ResourceNotFoundException();
        }
        const today = todayUtc();
        const page = await this.taskRepository.findPageByLinkedEmployee(organisationId, employeeId, pageable);
        return { content: page.content.map((task) => toTaskCard(task, today)), totalElements: page.totalElements };
    }

    /** API-12: who may be given the task and who may be linked are database facts, checked here. */
    private async checkedFields(organisationId: string, fields: TaskFields): Promise<TaskFields> {
        const assigneeUserIds = [...new Set(fields.assigneeUserIds)];
        if (!(await this.employeeService.areTaskAssigneeCandidates(organisationId, assigneeUserIds))) {
            throw new BusinessRuleException('errors.task.assigneeNotAvailable', {}, 'assigneeIds');
        }
        if (fields.linkedEmployeeId && !(await this.employeeService.exists(organisationId, fields.linkedEmployeeId))) {
            throw new BusinessRuleException('errors.task.linkedEmployeeNotFound', {}, 'linkedEmployeeId');
        }
        const description = fields.description && !isEmptyRichText(fields.description) ? fields.description : null;
        return { ...fields, assigneeUserIds, description };
    }

    private async insert(
        organisationId: string,
        fields: TaskFields,
        placement: TaskPlacement,
        actorId: string,
    ): Promise<string> {
        try {
            return await this.taskRepository.create(organisationId, fields, placement, actorId);
        } catch (caught) {
            if (classifyPrismaError(caught) === PrismaErrorKind.UNIQUE_VIOLATION) {
                throw new ConcurrentModificationException();
            }
            throw caught;
        }
    }

    private async requireState(organisationId: string, taskId: string): Promise<TaskStateRecord> {
        const task = await this.taskRepository.findState(organisationId, taskId);
        if (!task) {
            throw new ResourceNotFoundException();
        }
        return task;
    }
}
