import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';

import { UuidParam } from '../../../common/dto/uuid-param';
import { ApiErrors } from '../../../common/exception/api-errors.decorator';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { CurrentPrincipal } from '../../../common/security/current-principal.decorator';
import { can } from '../../../common/security/policies';
import type { Principal } from '../../../common/security/principal';
import { Authorize } from '../../../common/security/security.decorators';
import { TaskService } from '../service/task.service';
import type { TaskFields } from '../service/task.types';
import { TaskPlacementService } from '../service/task-placement.service';
import { CreateTaskRequest, PlaceTaskRequest, UpdateTaskRequest } from './dto/task.request';
import { AssignedTasksResponse, TaskBoardResponse, TaskCardResponse, TaskResponse } from './dto/task.response';
import { TaskBoardQuery } from './dto/task-board.query';
import { toAssignedTasksResponse, toTaskBoardResponse, toTaskCardResponse, toTaskResponse } from './mapper/task.mapper';

const TASK_ERRORS = [
    'INVALID_PARAMETER',
    'UNAUTHORIZED',
    'SESSION_EXPIRED',
    'FORBIDDEN',
    'RESOURCE_NOT_FOUND',
] as const;

const fieldsOf = (request: CreateTaskRequest | UpdateTaskRequest): TaskFields => ({
    title: request.title,
    priority: request.priority,
    description: request.description ?? null,
    dueAt: request.dueAt ? new Date(`${request.dueAt}T00:00:00Z`) : null,
    assigneeUserIds: request.assigneeIds,
    linkedEmployeeId: request.linkedEmployeeId ?? null,
});

const viewerOf = (principal: Principal): { userId: string; isAdmin: boolean } => ({
    userId: principal.userId,
    isAdmin: principal.hasAuthority('ADMIN'),
});

/** The company's task board: everyone reads it (scoped by role), admins manage, assignees move. */
@ApiTags('Tasks')
@Controller('api/v1/tasks')
export class TaskController {
    constructor(
        private readonly taskService: TaskService,
        private readonly placementService: TaskPlacementService,
    ) {}

    @Get()
    @Authorize(can.viewTasks)
    @ApiOperation({
        summary: 'The board: each column in order with at most 100 cards and its total (employees: their tasks only)',
        operationId: 'findTaskBoard',
    })
    @ZodResponse({ status: HttpStatus.OK, type: TaskBoardResponse })
    @ApiErrors('VALIDATION_FAILED', 'UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async board(@Query() query: TaskBoardQuery, @CurrentPrincipal() principal: Principal): Promise<TaskBoardResponse> {
        return toTaskBoardResponse(
            await this.taskService.findBoard(principal.organisationId, viewerOf(principal), {
                isMine: query.mine,
                assigneeUserId: query.assigneeId,
                linkedEmployeeId: query.linkedEmployeeId,
                priority: query.priority,
                isOverdue: query.isOverdue,
            }),
        );
    }

    @Get('assigned')
    @Authorize(can.viewTasks)
    @ApiOperation({
        summary: "The caller's open tasks, nearest due day first, undated last (at most 5)",
        operationId: 'listAssignedTasks',
    })
    @ZodResponse({ status: HttpStatus.OK, type: AssignedTasksResponse })
    @ApiErrors('UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async assigned(@CurrentPrincipal() principal: Principal): Promise<AssignedTasksResponse> {
        return toAssignedTasksResponse(await this.taskService.findAssigned(principal.organisationId, principal.userId));
    }

    @Post()
    @HttpCode(HttpStatus.OK)
    @Authorize(can.manageTasks)
    @Idempotent()
    @ApiOperation({
        summary: 'Create a task at the top of its column; its assignees are told',
        operationId: 'createTask',
    })
    @ZodResponse({ status: HttpStatus.OK, type: TaskResponse })
    @ApiErrors(
        'VALIDATION_FAILED',
        'INVALID_PARAMETER',
        'UNAUTHORIZED',
        'SESSION_EXPIRED',
        'FORBIDDEN',
        'IDEMPOTENCY_KEY_REUSED',
        'CONCURRENT_MODIFICATION',
        'BUSINESS_RULE_VIOLATION',
    )
    async create(@Body() request: CreateTaskRequest, @CurrentPrincipal() principal: Principal): Promise<TaskResponse> {
        return toTaskResponse(
            await this.taskService.create(
                principal.organisationId,
                { ...fieldsOf(request), column: request.column },
                principal.userId,
            ),
        );
    }

    @Get(':taskId')
    @Authorize(can.viewTask)
    @ApiOperation({
        summary: 'One task with its description, the latest 50 comments and the latest 50 history entries',
        operationId: 'findTask',
    })
    @ZodResponse({ status: HttpStatus.OK, type: TaskResponse })
    @ApiErrors(...TASK_ERRORS)
    async findOne(
        @UuidParam('taskId') taskId: string,
        @CurrentPrincipal() principal: Principal,
    ): Promise<TaskResponse> {
        return toTaskResponse(await this.taskService.findOne(principal.organisationId, taskId));
    }

    @Put(':taskId')
    @Authorize(can.manageTask)
    @ApiOperation({ summary: 'Edit every field of a task (optimistic lock on version)', operationId: 'updateTask' })
    @ZodResponse({ status: HttpStatus.OK, type: TaskResponse })
    @ApiErrors('VALIDATION_FAILED', ...TASK_ERRORS, 'CONCURRENT_MODIFICATION', 'BUSINESS_RULE_VIOLATION')
    async update(
        @UuidParam('taskId') taskId: string,
        @Body() request: UpdateTaskRequest,
        @CurrentPrincipal() principal: Principal,
    ): Promise<TaskResponse> {
        return toTaskResponse(
            await this.taskService.update(
                principal.organisationId,
                taskId,
                { ...fieldsOf(request), version: request.version },
                principal.userId,
            ),
        );
    }

    @Put(':taskId/placement')
    @Authorize(can.moveTask)
    @ApiOperation({
        summary: 'Move a card into a column between two neighbours (null = that end); a repeat changes nothing',
        operationId: 'placeTask',
    })
    @ZodResponse({ status: HttpStatus.OK, type: TaskCardResponse })
    @ApiErrors('VALIDATION_FAILED', ...TASK_ERRORS, 'CONCURRENT_MODIFICATION', 'BUSINESS_RULE_VIOLATION')
    async place(
        @UuidParam('taskId') taskId: string,
        @Body() request: PlaceTaskRequest,
        @CurrentPrincipal() principal: Principal,
    ): Promise<TaskCardResponse> {
        return toTaskCardResponse(
            await this.placementService.place(
                principal.organisationId,
                taskId,
                {
                    column: request.column,
                    afterTaskId: request.afterTaskId,
                    beforeTaskId: request.beforeTaskId,
                    version: request.version,
                },
                viewerOf(principal),
            ),
        );
    }

    @Delete(':taskId')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Authorize(can.manageTask)
    @ApiOperation({ summary: 'Delete a task with its comments (its history stays)', operationId: 'deleteTask' })
    @ApiErrors(...TASK_ERRORS)
    async remove(@UuidParam('taskId') taskId: string, @CurrentPrincipal() principal: Principal): Promise<void> {
        await this.taskService.remove(principal.organisationId, taskId);
    }
}
