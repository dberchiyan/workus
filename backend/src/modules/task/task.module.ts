import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { EmployeeModule } from '../employee/core/employee.module';
import { NotificationModule } from '../notification/notification.module';
import { EmployeeTaskController } from './controller/employee-task.controller';
import { TaskController } from './controller/task.controller';
import { TaskCommentController } from './controller/task-comment.controller';
import { TaskJobController } from './controller/task-job.controller';
import { TaskRepository } from './repository/task.repository';
import { TaskCommentRepository } from './repository/task-comment.repository';
import { TaskService } from './service/task.service';
import { TaskCommentService } from './service/task-comment.service';
import { TaskNotifier } from './service/task-notifier';
import { TaskPlacementService } from './service/task-placement.service';

@Module({
    imports: [EmployeeModule, AuditModule, NotificationModule],
    controllers: [TaskController, TaskCommentController, EmployeeTaskController, TaskJobController],
    providers: [
        TaskService,
        TaskPlacementService,
        TaskCommentService,
        TaskNotifier,
        TaskRepository,
        TaskCommentRepository,
    ],
})
export class TaskModule {}
