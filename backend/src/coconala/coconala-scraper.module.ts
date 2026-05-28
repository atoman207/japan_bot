import { Module } from '@nestjs/common';
import { CoconalaScraperService } from './coconala-scraper.service';
import { TasksModule } from '../tasks/tasks.module';
import { ProposalsModule } from '../proposals/proposals.module';
import { BlockListModule } from '../block-list/block-list.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [TasksModule, ProposalsModule, BlockListModule, NotificationsModule],
  providers: [CoconalaScraperService],
  exports: [CoconalaScraperService],
})
export class CoconalaScraperModule {}
