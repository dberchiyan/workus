import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';

import {
    BusinessRuleException,
    ConcurrentModificationException,
    ResourceNotFoundException,
} from '../../../common/exception/api.exception';
import { classifyPrismaError, PrismaErrorKind } from '../../../common/persistence/prisma-error';
import { todayUtc } from '../../../common/time/today-utc';
import { AuditService } from '../../audit/service/audit.service';
import { AuditAction, AuditTargetType } from '../../audit/service/audit-action';
import type { TaskStateRecord } from '../repository/record/task.record';
import { type TaskPlacement, TaskRepository } from '../repository/task.repository';
import type { PlaceTaskCommand, TaskCard } from './task.types';
import { taskMovedChanges } from './task-audit';
import { toTaskCard } from './task-card';
import { TaskColumn } from './task-column';
import { TaskNotifier } from './task-notifier';
import { MAX_RANK_LENGTH, rankBetween } from './task-rank';

interface RankBounds {
    lower: string;
    upper: string | undefined;
}

/** Who moves: an admin sees every card as a neighbour, anyone else only the cards they may see. */
export interface PlacementViewer {
    userId: string;
    isAdmin: boolean;
}

const doneAtFor = (
    column: TaskColumn,
    current: { boardColumn: string; doneAt: Date | null } | undefined,
): Date | null => {
    if (column !== TaskColumn.DONE) {
        return null;
    }
    return current?.boardColumn === TaskColumn.DONE ? current.doneAt : new Date();
};

/**
 * Where a card sits: the server computes its rank between the neighbours the client names (the
 * client never sends a rank), so a move writes one row. A rank that grows past MAX_RANK_LENGTH
 * re-ranks the whole column first, in the same transaction (decision 2026-12-06).
 */
@Injectable()
export class TaskPlacementService {
    constructor(
        private readonly taskRepository: TaskRepository,
        private readonly auditService: AuditService,
        private readonly notifier: TaskNotifier,
    ) {}

    /** The top of a column, for a new card. */
    async topOf(organisationId: string, column: TaskColumn): Promise<TaskPlacement> {
        const bounds = async (): Promise<RankBounds> => ({
            lower: '',
            upper: await this.taskRepository.findRankAfter(organisationId, column, '', undefined),
        });
        const rank = await this.rankIn(organisationId, column, bounds, await bounds());
        return { column, rank, doneAt: doneAtFor(column, undefined) };
    }

    /**
     * DATA-17: a move to where the card already is writes nothing (whatever version it carries);
     * otherwise a stale version — or a rank taken by a move into the same gap — is 409. Moving
     * into Review tells the creator, unless the creator moved it.
     */
    @Transactional()
    async place(
        organisationId: string,
        taskId: string,
        command: PlaceTaskCommand,
        viewer: PlacementViewer,
    ): Promise<TaskCard> {
        const task = await this.taskRepository.findState(organisationId, taskId);
        if (!task) {
            throw new ResourceNotFoundException();
        }
        const bounds = (): Promise<RankBounds> => this.boundsOf(organisationId, taskId, command, viewer);
        const current = await bounds();
        if (task.boardColumn === command.column && isBetween(task.rank, current)) {
            return this.cardOf(organisationId, taskId);
        }
        if (task.version !== command.version) {
            throw new ConcurrentModificationException();
        }
        const rank = await this.rankIn(organisationId, command.column, bounds, current);
        await this.write(
            organisationId,
            task,
            { column: command.column, rank, doneAt: doneAtFor(command.column, task) },
            viewer.userId,
        );
        await this.auditService.record({
            action: AuditAction.TASK_MOVED,
            employeeId: null,
            target: { type: AuditTargetType.TASK, id: taskId, label: task.title },
            changes: taskMovedChanges(task.boardColumn, command.column),
        });
        if (command.column === TaskColumn.REVIEW && task.boardColumn !== TaskColumn.REVIEW) {
            await this.notifier.notifyInReview(organisationId, taskId, task.createdBy, viewer.userId);
        }
        return this.cardOf(organisationId, taskId);
    }

    /** A rank between the bounds; when it would be too long, the column is re-ranked and the bounds read again. */
    private async rankIn(
        organisationId: string,
        column: TaskColumn,
        bounds: () => Promise<RankBounds>,
        known: RankBounds,
    ): Promise<string> {
        const rank = rankBetween(known.lower, known.upper);
        if (rank.length <= MAX_RANK_LENGTH) {
            return rank;
        }
        const count = await this.taskRepository.lockColumn(organisationId, column);
        await this.taskRepository.rerankColumn(organisationId, column, count);
        const again = await bounds();
        return rankBetween(again.lower, again.upper);
    }

    /**
     * The gap the client named: right after `afterTaskId`, else right before `beforeTaskId`, else
     * the top. A neighbour that is the card itself, not in that column or not visible to the
     * caller is 422 — the same answer as an unknown id.
     */
    private async boundsOf(
        organisationId: string,
        taskId: string,
        command: PlaceTaskCommand,
        viewer: PlacementViewer,
    ): Promise<RankBounds> {
        const after = await this.neighbourRank(
            organisationId,
            taskId,
            command.afterTaskId,
            command.column,
            viewer,
            'afterTaskId',
        );
        const before = await this.neighbourRank(
            organisationId,
            taskId,
            command.beforeTaskId,
            command.column,
            viewer,
            'beforeTaskId',
        );
        if (after !== undefined && before !== undefined && after >= before) {
            throw new BusinessRuleException('errors.task.neighboursOutOfOrder', {}, 'beforeTaskId');
        }
        if (after !== undefined) {
            return {
                lower: after,
                upper: await this.taskRepository.findRankAfter(organisationId, command.column, after, taskId),
            };
        }
        if (before !== undefined) {
            return {
                lower: await this.taskRepository.findRankBefore(organisationId, command.column, before, taskId),
                upper: before,
            };
        }
        return {
            lower: '',
            upper: await this.taskRepository.findRankAfter(organisationId, command.column, '', taskId),
        };
    }

    private async neighbourRank(
        organisationId: string,
        taskId: string,
        neighbourId: string | null,
        column: TaskColumn,
        viewer: PlacementViewer,
        field: 'afterTaskId' | 'beforeTaskId',
    ): Promise<string | undefined> {
        if (neighbourId === null) {
            return undefined;
        }
        const rank =
            neighbourId === taskId
                ? null
                : await this.taskRepository.findVisibleRank(
                      organisationId,
                      neighbourId,
                      column,
                      viewer.isAdmin ? undefined : viewer.userId,
                  );
        if (rank === null) {
            throw new BusinessRuleException('errors.task.neighbourNotFound', {}, field);
        }
        return rank;
    }

    private async write(
        organisationId: string,
        task: TaskStateRecord,
        placement: TaskPlacement,
        actorId: string,
    ): Promise<void> {
        try {
            if (!(await this.taskRepository.place(organisationId, task.id, task.version, placement, actorId))) {
                throw new ConcurrentModificationException();
            }
        } catch (caught) {
            if (classifyPrismaError(caught) === PrismaErrorKind.UNIQUE_VIOLATION) {
                throw new ConcurrentModificationException();
            }
            throw caught;
        }
    }

    private async cardOf(organisationId: string, taskId: string): Promise<TaskCard> {
        const [task] = await this.taskRepository.findCardsByIds(organisationId, [taskId]);
        if (!task) {
            throw new ResourceNotFoundException();
        }
        return toTaskCard(task, todayUtc());
    }
}

const isBetween = (rank: string, bounds: RankBounds): boolean =>
    rank > bounds.lower && (bounds.upper === undefined || rank < bounds.upper);
