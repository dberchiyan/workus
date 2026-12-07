import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';

import { ApiErrors } from '../../../common/exception/api-errors.decorator';
import { IdempotencyExempt } from '../../../common/idempotency/idempotent.decorator';
import { can } from '../../../common/security/policies';
import { Authorize } from '../../../common/security/security.decorators';
import { TaskNotifier } from '../service/task-notifier';
import { JobRunResponse } from './dto/task.response';
import { toJobRunResponse } from './mapper/task.mapper';

/** QA-2: runs the daily due-tomorrow reminders on demand, under the cron's lock (platform admins). */
@ApiTags('Jobs')
@Controller('api/v1/task-due-reminder-runs')
export class TaskJobController {
    constructor(private readonly notifier: TaskNotifier) {}

    @Post()
    @HttpCode(HttpStatus.OK)
    @Authorize(can.runJobs)
    @IdempotencyExempt('A second run the same day finds the reminders sent and sends nothing')
    @ApiOperation({
        summary: 'Run the due-tomorrow task reminders now (skipped while another run holds the lock)',
        operationId: 'runTaskDueReminders',
    })
    @ZodResponse({ status: HttpStatus.OK, type: JobRunResponse })
    @ApiErrors('UNAUTHORIZED', 'SESSION_EXPIRED', 'FORBIDDEN')
    async run(): Promise<JobRunResponse> {
        return toJobRunResponse(await this.notifier.runDueReminders());
    }
}
