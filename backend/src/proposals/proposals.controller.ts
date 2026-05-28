import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { ProposalGeneratorService } from './proposal-generator.service';
import { ProposalSubmitterService } from './proposal-submitter.service';
import { TasksService } from '../tasks/tasks.service';
import { parsePlatform } from '../platform/platform';

@Controller('proposals')
export class ProposalsController {
  constructor(
    private readonly proposals: ProposalsService,
    private readonly generator: ProposalGeneratorService,
    private readonly submitter: ProposalSubmitterService,
    private readonly tasks: TasksService,
  ) {}

  @Get()
  list(
    @Query('status') status?: string,
    @Query('task_id') taskId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('platform') platform?: string,
  ) {
    return this.proposals.list({
      status,
      taskId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
      platform: parsePlatform(platform),
    });
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.proposals.findById(id, parsePlatform(platform));
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: any, @Query('platform') platform?: string) {
    return this.proposals.update(id, body, parsePlatform(platform));
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.proposals.deleteById(id, parsePlatform(platform));
  }

  @Post(':id/approve')
  approve(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.proposals.approve(id, parsePlatform(platform));
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.proposals.reject(id, parsePlatform(platform));
  }

  @Post(':id/mark-sent')
  markSent(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.proposals.markSent(id, parsePlatform(platform));
  }

  @Post('generate/:taskId')
  async generate(
    @Param('taskId') taskId: string,
    @Query('force') force?: string,
    @Query('platform') platform?: string,
  ) {
    const p = parsePlatform(platform);
    const task = await this.tasks.findById(taskId, p);
    const forceBool = force === '1' || force === 'true';
    await this.generator.generateForTask(task, { force: forceBool });
    return this.proposals.list({ taskId, limit: 1, platform: p });
  }

  @Post(':id/submit')
  submit(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.submitter.submit(id, parsePlatform(platform));
  }
}
