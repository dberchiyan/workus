import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';

import { ApiErrors } from '../../../../common/exception/api-errors.decorator';
import { CurrentPrincipal } from '../../../../common/security/current-principal.decorator';
import { can } from '../../../../common/security/policies';
import type { Principal } from '../../../../common/security/principal';
import { Authorize } from '../../../../common/security/security.decorators';
import { EmployeeService } from '../service/employee.service';
import {
    PositionOptionsResponse,
    ResponsibleCandidateQuery,
    ResponsibleCandidatesResponse,
    TaskAssigneeCandidatesResponse,
} from './dto/employee-options.response';
import { toPositionOptionsResponse, toResponsibleCandidatesResponse } from './mapper/employee.mapper';

/** Choices for the "Add employee" form and the task form's assignee picker. */
@ApiTags('Employees')
@Controller('api/v1')
export class EmployeeOptionController {
    constructor(private readonly employeeService: EmployeeService) {}

    @Get('positions')
    @Authorize(can.manageEmployees)
    @ApiOperation({ summary: 'List positions grouped by category, for the position picker' })
    @ZodResponse({ status: HttpStatus.OK, type: PositionOptionsResponse })
    @ApiErrors('UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async positions(@CurrentPrincipal() principal: Principal): Promise<PositionOptionsResponse> {
        return toPositionOptionsResponse(await this.employeeService.positionOptions(principal.organisationId));
    }

    @Get('responsible-candidates')
    @Authorize(can.manageEmployees)
    @ApiOperation({ summary: 'Search people who can be responsible for an employee' })
    @ZodResponse({ status: HttpStatus.OK, type: ResponsibleCandidatesResponse })
    @ApiErrors('VALIDATION_FAILED', 'UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async responsibleCandidates(
        @CurrentPrincipal() principal: Principal,
        @Query() query: ResponsibleCandidateQuery,
    ): Promise<ResponsibleCandidatesResponse> {
        return toResponsibleCandidatesResponse(
            await this.employeeService.responsibleCandidates(principal.organisationId, query.search),
        );
    }

    @Get('task-assignee-candidates')
    @Authorize(can.manageTasks)
    @ApiOperation({
        summary: 'Search people a task can be given to: admins, owners and active employees (at most 20)',
        operationId: 'listTaskAssigneeCandidates',
    })
    @ZodResponse({ status: HttpStatus.OK, type: TaskAssigneeCandidatesResponse })
    @ApiErrors('VALIDATION_FAILED', 'UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async taskAssigneeCandidates(
        @CurrentPrincipal() principal: Principal,
        @Query() query: ResponsibleCandidateQuery,
    ): Promise<TaskAssigneeCandidatesResponse> {
        return toResponsibleCandidatesResponse(
            await this.employeeService.taskAssigneeCandidates(principal.organisationId, query.search),
        );
    }
}
