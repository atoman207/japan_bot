import { Module } from '@nestjs/common';
import { ScraperService } from './scraper.service';
import { ScraperController } from './scraper.controller';
import { TasksModule } from '../tasks/tasks.module';
import { ProposalsModule } from '../proposals/proposals.module';
import { BlockListModule } from '../block-list/block-list.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [TasksModule, ProposalsModule, BlockListModule, NotificationsModule],
  providers: [ScraperService],
  controllers: [ScraperController],
})
export class ScraperModule {}
