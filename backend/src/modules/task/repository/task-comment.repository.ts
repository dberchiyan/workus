import { Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import type { PrismaService } from '../../../common/persistence/prisma.service';
import { type TaskCommentRecord, taskCommentSelect } from './record/task.record';

@Injectable()
export class TaskCommentRepository {
    constructor(private readonly txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>) {}

    create(organisationId: string, taskId: string, authorId: string, body: string): Promise<TaskCommentRecord> {
        return this.txHost.tx.taskComment.create({
            data: { organisationId, taskId, authorId, body },
            select: taskCommentSelect,
        });
    }

    /** The author's own comment on this task, edited; null when it is not theirs (or gone). */
    async update(
        organisationId: string,
        taskId: string,
        commentId: string,
        authorId: string,
        body: string,
        editedAt: Date,
    ): Promise<TaskCommentRecord | null> {
        const { count } = await this.txHost.tx.taskComment.updateMany({
            where: { id: commentId, organisationId, taskId, authorId },
            data: { body, editedAt },
        });
        return count === 0
            ? null
            : this.txHost.tx.taskComment.findUnique({
                  where: { id: commentId, organisationId },
                  select: taskCommentSelect,
              });
    }

    /** Deletes the author's own comment on this task; false when it is not theirs (or gone). */
    async delete(organisationId: string, taskId: string, commentId: string, authorId: string): Promise<boolean> {
        const { count } = await this.txHost.tx.taskComment.deleteMany({
            where: { id: commentId, organisationId, taskId, authorId },
        });
        return count > 0;
    }
}
