import { Module } from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { ProposalsController } from './proposals.controller';
import { ProposalGeneratorService } from './proposal-generator.service';
import { ProposalSubmitterService } from './proposal-submitter.service';
import { SettingsModule } from '../settings/settings.module';
import { TasksModule } from '../tasks/tasks.module';
import { CrowdworksModule } from '../crowdworks/crowdworks.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [SettingsModule, TasksModule, CrowdworksModule, NotificationsModule],
  providers: [ProposalsService, ProposalGeneratorService, ProposalSubmitterService],
  controllers: [ProposalsController],
  exports: [ProposalsService, ProposalGeneratorService, ProposalSubmitterService],
})
export class ProposalsModule {}
