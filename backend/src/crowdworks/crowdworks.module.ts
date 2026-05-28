import { Module } from '@nestjs/common';
import { CrowdworksService } from './crowdworks.service';
import { CrowdworksController, PlatformMeController } from './crowdworks.controller';

@Module({
  controllers: [CrowdworksController, PlatformMeController],
  providers: [CrowdworksService],
  exports: [CrowdworksService],
})
export class CrowdworksModule {}
