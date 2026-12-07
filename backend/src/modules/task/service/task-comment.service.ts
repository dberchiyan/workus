import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';

import { ResourceNotFoundException } from '../../../common/exception/api.exception';
import type { TaskCommentRecord } from '../repository/record/task.record';
import { TaskRepository } from '../repository/task.repository';
import { TaskCommentRepository } from '../repository/task-comment.repository';

/**
 * Comments on a task: admins and the task's assignees write them; only the author edits or
 * deletes one (deleted physically). Not audited and nobody is notified (product decision,
 * 2026-12-06). Policies have checked who may act.
 */
@Injectable()
export class TaskCommentService {
    constructor(
        private readonly taskRepository: TaskRepository,
        private readonly commentRepository: TaskCommentRepository,
    ) {}

    @Transactional()
    async add(organisationId: string, taskId: string, body: string, authorId: string): Promise<TaskCommentRecord> {
        if (!(await this.taskRepository.findNotice(organisationId, taskId))) {
            throw new ResourceNotFoundException();
        }
        return this.commentRepository.create(organisationId, taskId, authorId, body);
    }

    @Transactional()
    async edit(
        organisationId: string,
        taskId: string,
        commentId: string,
        body: string,
        authorId: string,
    ): Promise<TaskCommentRecord> {
        const comment = await this.commentRepository.update(
            organisationId,
            taskId,
            commentId,
            authorId,
            body,
            new Date(),
        );
        if (!comment) {
            throw new ResourceNotFoundException();
        }
        return comment;
    }

    async remove(organisationId: string, taskId: string, commentId: string, authorId: string): Promise<void> {
        if (!(await this.commentRepository.delete(organisationId, taskId, commentId, authorId))) {
            throw new ResourceNotFoundException();
        }
    }
}
