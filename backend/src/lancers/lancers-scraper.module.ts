import { Module } from '@nestjs/common';
import { LancersScraperService } from './lancers-scraper.service';
import { TasksModule } from '../tasks/tasks.module';
import { ProposalsModule } from '../proposals/proposals.module';
import { BlockListModule } from '../block-list/block-list.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [TasksModule, ProposalsModule, BlockListModule, NotificationsModule],
  providers: [LancersScraperService],
  exports: [LancersScraperService],
})
export class LancersScraperModule {}
