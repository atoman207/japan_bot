import { Controller, Get, Post, Query } from '@nestjs/common';
import { ScraperService } from './scraper.service';

@Controller('scraper')
export class ScraperController {
  constructor(private readonly scraper: ScraperService) {}

  @Get('status')
  status() {
    return this.scraper.getStatus();
  }

  @Post('run')
  run(
    @Query('category') category?: string,
    @Query('platform') platform?: string,
  ) {
    return this.scraper.runOnce(category ?? 'system');
  }
}
