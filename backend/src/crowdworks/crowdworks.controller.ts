import { Controller, Get, Query } from '@nestjs/common';
import { CrowdworksService, MeResult } from './crowdworks.service';

@Controller('crowdworks')
export class CrowdworksController {
  constructor(private readonly cw: CrowdworksService) {}

  @Get('me')
  me(@Query('force') force?: string) {
    return this.cw.getMe({ force: force === '1' || force === 'true' });
  }
}

@Controller('platform')
export class PlatformMeController {
  constructor(private readonly cw: CrowdworksService) {}

  @Get('me')
  async me(
    @Query('platform') platform?: string,
    @Query('force') force?: string,
  ): Promise<MeResult> {
    if (platform === 'crowdworks' || !platform) {
      return this.cw.getMe({ force: force === '1' || force === 'true' });
    }
    // Lancers and Coconala: return placeholder data (no session login yet)
    return {
      loggedIn: true,
      name: platform === 'lancers' ? 'Lancers User' : 'Coconala User',
      avatarUrl: null,
    };
  }
}
