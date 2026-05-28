import { Controller, Delete, Get, Param, Query } from '@nestjs/common';
import { TasksService } from './tasks.service';
import { TaskDetailsService } from './task-details.service';
import { parsePlatform } from '../platform/platform';

@Controller('tasks')
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly details: TaskDetailsService,
  ) {}

  @Get()
  list(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('platform') platform?: string,
  ) {
    return this.tasks.list({
      status,
      category,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
      platform: parsePlatform(platform),
    });
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.tasks.findById(id, parsePlatform(platform));
  }

  @Get(':id/details')
  fetchDetails(@Param('id') id: string, @Query('url') url?: string, @Query('platform') platform?: string) {
    return this.details.get(id, url, parsePlatform(platform));
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.tasks.delete(id, parsePlatform(platform));
  }
}
