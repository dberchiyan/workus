import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';

import { ApiPageable, type Pageable, PageableQuery } from '../../../common/dto/pageable';
import { UuidParam } from '../../../common/dto/uuid-param';
import { ApiErrors } from '../../../common/exception/api-errors.decorator';
import { CurrentPrincipal } from '../../../common/security/current-principal.decorator';
import { can } from '../../../common/security/policies';
import type { Principal } from '../../../common/security/principal';
import { Authorize } from '../../../common/security/security.decorators';
import { TaskService } from '../service/task.service';
import { TASK_PAGEABLE, type TaskSortField } from '../service/task-sort';
import { TaskCardPageResponse } from './dto/task.response';
import { toTaskCardPageResponse } from './mapper/task.mapper';

/** CORE-17: tasks linked to an employee (profile → Tasks) are task data, so the task module hosts them. */
@ApiTags('Tasks')
@Controller('api/v1/employees/:employeeId/tasks')
export class EmployeeTaskController {
    constructor(private readonly taskService: TaskService) {}

    @Get()
    @Authorize(can.viewEmployeeTasks)
    @ApiOperation({
        summary: 'A page of the tasks linked to an employee, newest first',
        operationId: 'listEmployeeTasks',
    })
    @ApiPageable(TASK_PAGEABLE)
    @ZodResponse({ status: HttpStatus.OK, type: TaskCardPageResponse })
    @ApiErrors('INVALID_PARAMETER', 'UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN', 'RESOURCE_NOT_FOUND')
    async list(
        @UuidParam('employeeId') employeeId: string,
        @CurrentPrincipal() principal: Principal,
        @PageableQuery(TASK_PAGEABLE) pageable: Pageable<TaskSortField>,
    ): Promise<TaskCardPageResponse> {
        return toTaskCardPageResponse(
            await this.taskService.findForEmployee(principal.organisationId, employeeId, pageable),
        );
    }
}
