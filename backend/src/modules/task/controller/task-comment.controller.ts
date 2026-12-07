import { Body, Controller, Delete, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';

import { UuidParam } from '../../../common/dto/uuid-param';
import { ApiErrors } from '../../../common/exception/api-errors.decorator';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { CurrentPrincipal } from '../../../common/security/current-principal.decorator';
import { can } from '../../../common/security/policies';
import type { Principal } from '../../../common/security/principal';
import { Authorize } from '../../../common/security/security.decorators';
import { TaskCommentService } from '../service/task-comment.service';
import { TaskCommentResponse } from './dto/task.response';
import { TaskCommentRequest } from './dto/task-comment.request';
import { toTaskCommentResponse } from './mapper/task.mapper';

const COMMENT_ERRORS = [
    'INVALID_PARAMETER',
    'UNAUTHORIZED',
    'SESSION_EXPIRED',
    'FORBIDDEN',
    'RESOURCE_NOT_FOUND',
] as const;

/** Comments on a task: admins and its assignees write; only the author edits or deletes. */
@ApiTags('Tasks')
@Controller('api/v1/tasks/:taskId/comments')
export class TaskCommentController {
    constructor(private readonly commentService: TaskCommentService) {}

    @Post()
    @HttpCode(HttpStatus.OK)
    @Authorize(can.commentTask)
    @Idempotent()
    @ApiOperation({ summary: 'Comment on a task (admins and its assignees)', operationId: 'addTaskComment' })
    @ZodResponse({ status: HttpStatus.OK, type: TaskCommentResponse })
    @ApiErrors('VALIDATION_FAILED', ...COMMENT_ERRORS, 'IDEMPOTENCY_KEY_REUSED')
    async add(
        @UuidParam('taskId') taskId: string,
        @Body() request: TaskCommentRequest,
        @CurrentPrincipal() principal: Principal,
    ): Promise<TaskCommentResponse> {
        return toTaskCommentResponse(
            await this.commentService.add(principal.organisationId, taskId, request.body, principal.userId),
        );
    }

    @Put(':commentId')
    @Authorize(can.editTaskComment)
    @ApiOperation({ summary: 'Edit own comment on a task (its author only)', operationId: 'updateTaskComment' })
    @ZodResponse({ status: HttpStatus.OK, type: TaskCommentResponse })
    @ApiErrors('VALIDATION_FAILED', ...COMMENT_ERRORS)
    async edit(
        @UuidParam('taskId') taskId: string,
        @UuidParam('commentId') commentId: string,
        @Body() request: TaskCommentRequest,
        @CurrentPrincipal() principal: Principal,
    ): Promise<TaskCommentResponse> {
        return toTaskCommentResponse(
            await this.commentService.edit(principal.organisationId, taskId, commentId, request.body, principal.userId),
        );
    }

    @Delete(':commentId')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Authorize(can.editTaskComment)
    @ApiOperation({ summary: 'Delete own comment on a task (its author only)', operationId: 'deleteTaskComment' })
    @ApiErrors(...COMMENT_ERRORS)
    async remove(
        @UuidParam('taskId') taskId: string,
        @UuidParam('commentId') commentId: string,
        @CurrentPrincipal() principal: Principal,
    ): Promise<void> {
        await this.commentService.remove(principal.organisationId, taskId, commentId, principal.userId);
    }
}
