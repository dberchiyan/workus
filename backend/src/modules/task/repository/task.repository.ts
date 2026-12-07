import { Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { z } from 'zod';

import type { Pageable } from '../../../common/dto/pageable';
import type { RichTextDoc } from '../../../common/dto/rich-text';
import { toPrismaPage } from '../../../common/persistence/pageable';
import type { PrismaService } from '../../../common/persistence/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import type { TaskBoardCriteria } from '../service/filter/task-board.criteria';
import type { TaskFields } from '../service/task.types';
import { MAX_CARDS_PER_COLUMN } from '../service/task-bounds';
import { TaskColumn } from '../service/task-column';
import { RERANK_SPACE, RERANK_WIDTH } from '../service/task-rank';
import type { TaskSortField } from '../service/task-sort';
import {
    type TaskCardRecord,
    taskCardSelect,
    type TaskDetailRecord,
    taskDetailSelect,
    type TaskNoticeRecord,
    taskNoticeSelect,
    type TaskStateRecord,
    taskStateSelect,
} from './record/task.record';
import { boardFilterSql, visibleTo } from './task-where';

const boardRowsSchema = z.array(z.object({ id: z.string(), column: z.string(), total: z.number().int() }));
const countRowsSchema = z.array(z.object({ total: z.number().int() }));
const lockRowsSchema = z.array(z.object({ isLocked: z.boolean() }));

export interface BoardRow {
    id: string;
    column: string;
    total: number;
}

export interface TaskPlacement {
    column: TaskColumn;
    rank: string;
    doneAt: Date | null;
}

const orderByFor = (_field: TaskSortField, direction: Prisma.SortOrder): Prisma.TaskOrderByWithRelationInput[] => [
    { createdAt: direction },
];

/** jsonb: a document, or SQL NULL (Prisma.DbNull) when there is no description. */
const descriptionJson = (doc: RichTextDoc | null): Prisma.InputJsonValue | typeof Prisma.DbNull =>
    doc === null ? Prisma.DbNull : (doc as unknown as Prisma.InputJsonValue);

const dataOf = (fields: TaskFields) => ({
    title: fields.title,
    priority: fields.priority,
    description: descriptionJson(fields.description),
    dueAt: fields.dueAt,
    linkedEmployeeId: fields.linkedEmployeeId,
});

@Injectable()
export class TaskRepository {
    constructor(private readonly txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>) {}

    /** Ids of the first MAX_CARDS_PER_COLUMN cards of each column by rank, with each column's total. */
    async findBoardRows(organisationId: string, criteria: TaskBoardCriteria): Promise<BoardRow[]> {
        const rows = await this.txHost.tx.$queryRaw<unknown[]>`
            SELECT ranked.id, ranked.column, ranked.total FROM (
                SELECT t.id::text AS id, t.board_column AS column,
                       row_number() OVER (PARTITION BY t.board_column ORDER BY t.rank) AS position,
                       (count(*) OVER (PARTITION BY t.board_column))::int AS total
                FROM tasks t
                WHERE t.organisation_id = ${organisationId}::uuid AND ${boardFilterSql(criteria)}
            ) AS ranked
            WHERE ranked.position <= ${MAX_CARDS_PER_COLUMN}`;
        return boardRowsSchema.parse(rows);
    }

    /** Cards by id, in rank order. */
    findCardsByIds(organisationId: string, ids: string[]): Promise<TaskCardRecord[]> {
        return this.txHost.tx.task.findMany({
            where: { organisationId, id: { in: ids } },
            select: taskCardSelect,
            orderBy: [{ rank: 'asc' }],
            take: ids.length,
        });
    }

    findDetail(organisationId: string, id: string): Promise<TaskDetailRecord | null> {
        return this.txHost.tx.task.findUnique({ where: { id, organisationId }, select: taskDetailSelect });
    }

    findState(organisationId: string, id: string): Promise<TaskStateRecord | null> {
        return this.txHost.tx.task.findUnique({ where: { id, organisationId }, select: taskStateSelect });
    }

    /** The rank of a card in the column that the viewer may see (all of them for an admin), else null. */
    async findVisibleRank(
        organisationId: string,
        id: string,
        column: TaskColumn,
        viewerUserId: string | undefined,
    ): Promise<string | null> {
        const task = await this.txHost.tx.task.findFirst({
            where: { id, organisationId, boardColumn: column, ...(viewerUserId ? visibleTo(viewerUserId) : {}) },
            select: { rank: true },
        });
        return task?.rank ?? null;
    }

    /** The first rank after `after` in the column (another card than `exceptId`), if any. */
    async findRankAfter(
        organisationId: string,
        column: TaskColumn,
        after: string,
        exceptId: string | undefined,
    ): Promise<string | undefined> {
        const task = await this.txHost.tx.task.findFirst({
            where: {
                organisationId,
                boardColumn: column,
                rank: { gt: after },
                ...(exceptId ? { NOT: { id: exceptId } } : {}),
            },
            select: { rank: true },
            orderBy: { rank: 'asc' },
        });
        return task?.rank;
    }

    /** The last rank before `before` in the column (another card than `exceptId`), or '' when none. */
    async findRankBefore(
        organisationId: string,
        column: TaskColumn,
        before: string,
        exceptId: string,
    ): Promise<string> {
        const task = await this.txHost.tx.task.findFirst({
            where: { organisationId, boardColumn: column, rank: { lt: before }, NOT: { id: exceptId } },
            select: { rank: true },
            orderBy: { rank: 'desc' },
        });
        return task?.rank ?? '';
    }

    /** Creates the task and its assignees; returns its id. */
    async create(
        organisationId: string,
        fields: TaskFields,
        placement: TaskPlacement,
        createdBy: string,
    ): Promise<string> {
        const task = await this.txHost.tx.task.create({
            data: {
                organisationId,
                ...dataOf(fields),
                boardColumn: placement.column,
                rank: placement.rank,
                doneAt: placement.doneAt,
                createdBy,
            },
            select: { id: true },
        });
        await this.txHost.tx.taskAssignee.createMany({
            data: fields.assigneeUserIds.map((userId) => ({ organisationId, taskId: task.id, userId, createdBy })),
        });
        return task.id;
    }

    /** Optimistic update of the fields (false → the version is stale); assignees replaced when given. */
    async update(
        organisationId: string,
        id: string,
        version: number,
        fields: TaskFields,
        assigneeUserIds: string[] | undefined,
        updatedBy: string,
    ): Promise<boolean> {
        const { count } = await this.txHost.tx.task.updateMany({
            where: { id, organisationId, version },
            data: { ...dataOf(fields), updatedBy, version: { increment: 1 } },
        });
        if (count === 0) {
            return false;
        }
        if (assigneeUserIds) {
            await this.txHost.tx.taskAssignee.deleteMany({ where: { organisationId, taskId: id } });
            await this.txHost.tx.taskAssignee.createMany({
                data: assigneeUserIds.map((userId) => ({ organisationId, taskId: id, userId, createdBy: updatedBy })),
            });
        }
        return true;
    }

    /** Optimistic move (false → the version is stale). A rank taken meanwhile fails the unique constraint. */
    async place(
        organisationId: string,
        id: string,
        version: number,
        placement: TaskPlacement,
        updatedBy: string,
    ): Promise<boolean> {
        const { count } = await this.txHost.tx.task.updateMany({
            where: { id, organisationId, version },
            data: {
                boardColumn: placement.column,
                rank: placement.rank,
                doneAt: placement.doneAt,
                updatedBy,
                version: { increment: 1 },
            },
        });
        return count > 0;
    }

    /** Deletes the task; its assignees and comments go with it (FK cascade). */
    async delete(organisationId: string, id: string): Promise<boolean> {
        const { count } = await this.txHost.tx.task.deleteMany({ where: { id, organisationId } });
        return count > 0;
    }

    /**
     * DATA-15: a re-rank rewrites every key of the column; locking its rows first keeps a move that
     * runs at the same time from placing a card between keys that are about to change.
     */
    async lockColumn(organisationId: string, column: TaskColumn): Promise<number> {
        const rows = await this.txHost.tx.$queryRaw<unknown[]>`
            SELECT count(*)::int AS total FROM (
                SELECT 1 FROM tasks
                WHERE organisation_id = ${organisationId}::uuid AND board_column = ${column}
                FOR UPDATE
            ) AS locked`;
        return countRowsSchema.parse(rows)[0]?.total ?? 0;
    }

    /**
     * Gives the column's cards evenly spaced keys in their current order, in one statement (the
     * unique constraint is checked at its end, so keys may pass each other on the way).
     */
    async rerankColumn(organisationId: string, column: TaskColumn, count: number): Promise<void> {
        const step = Math.floor(RERANK_SPACE / (count + 1));
        await this.txHost.tx.$executeRaw`
            UPDATE tasks AS t
            SET rank = rtrim(lpad(to_hex(ordered.position * ${step}::bigint), ${RERANK_WIDTH}, '0'), '0')
            FROM (
                SELECT id, row_number() OVER (ORDER BY rank, id) AS position
                FROM tasks
                WHERE organisation_id = ${organisationId}::uuid AND board_column = ${column}
            ) AS ordered
            WHERE t.id = ordered.id`;
    }

    /** The user's open tasks: nearest due day first, undated last. */
    findAssigned(organisationId: string, userId: string, take: number): Promise<TaskCardRecord[]> {
        return this.txHost.tx.task.findMany({
            where: { organisationId, boardColumn: { not: TaskColumn.DONE }, assignees: { some: { userId } } },
            select: taskCardSelect,
            orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
            take,
        });
    }

    async findPageByLinkedEmployee(
        organisationId: string,
        employeeId: string,
        pageable: Pageable<TaskSortField>,
    ): Promise<{ content: TaskCardRecord[]; totalElements: number }> {
        const where = { organisationId, linkedEmployeeId: employeeId } satisfies Prisma.TaskWhereInput;
        const page = toPrismaPage(pageable, orderByFor, (direction) => ({ id: direction }));
        const [totalElements, content] = await Promise.all([
            this.txHost.tx.task.count({ where }),
            this.txHost.tx.task.findMany({ where, select: taskCardSelect, ...page }),
        ]);
        return { content, totalElements };
    }

    /** A task's facts for a notice (title, due day, assignees). */
    findNotice(organisationId: string, id: string): Promise<TaskNoticeRecord | null> {
        return this.txHost.tx.task.findUnique({ where: { id, organisationId }, select: taskNoticeSelect });
    }

    /** Open tasks of every organisation due on the day (the reminder job). */
    findDueOn(day: Date, afterId: string | undefined, take: number): Promise<TaskNoticeRecord[]> {
        return this.txHost.tx.task.findMany({
            where: {
                dueAt: day,
                boardColumn: { not: TaskColumn.DONE },
                ...(afterId === undefined ? {} : { id: { gt: afterId } }),
            },
            select: taskNoticeSelect,
            orderBy: { id: 'asc' },
            take,
        });
    }

    /**
     * DATA-43: the job's lock, shared by the cron and its run endpoint; held until the transaction
     * ends, so another instance (or a run at the same time) skips instead of sending twice.
     */
    async tryLockJob(name: string): Promise<boolean> {
        const rows = await this.txHost.tx.$queryRaw<unknown[]>`
            SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS "isLocked"`;
        return lockRowsSchema.parse(rows)[0]?.isLocked ?? false;
    }
}
