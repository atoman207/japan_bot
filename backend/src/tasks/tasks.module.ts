import { Module } from '@nestjs/common';
import { TasksService } from './tasks.service';
import { TaskDetailsService } from './task-details.service';
import { TasksController } from './tasks.controller';

@Module({
  providers: [TasksService, TaskDetailsService],
  controllers: [TasksController],
  exports: [TasksService, TaskDetailsService],
})
export class TasksModule {}
