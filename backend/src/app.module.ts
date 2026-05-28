import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import { SupabaseModule } from './supabase/supabase.module';
import { BrowserModule } from './browser/browser.module';
import { TasksModule } from './tasks/tasks.module';
import { ProposalsModule } from './proposals/proposals.module';
import { SettingsModule } from './settings/settings.module';
import { ScraperModule } from './scraper/scraper.module';
import { HealthModule } from './health/health.module';
import { CrowdworksModule } from './crowdworks/crowdworks.module';
import { BlockListModule } from './block-list/block-list.module';
import { LancersScraperModule } from './lancers/lancers-scraper.module';
import { CoconalaScraperModule } from './coconala/coconala-scraper.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    SupabaseModule,
    BrowserModule,
    CrowdworksModule,
    TasksModule,
    ProposalsModule,
    SettingsModule,
    ScraperModule,
    HealthModule,
    BlockListModule,
    LancersScraperModule,
    CoconalaScraperModule,
  ],
})
export class AppModule {}
