import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { BlockListService } from './block-list.service';
import { parsePlatform } from '../platform/platform';

interface AddBlockedDto {
  client_name: string;
  client_url?: string;
  notes?: string;
}

@Controller('block-list')
export class BlockListController {
  constructor(private readonly svc: BlockListService) {}

  @Get()
  list(@Query('platform') platform?: string) {
    return this.svc.list(parsePlatform(platform));
  }

  @Post()
  add(@Body() body: AddBlockedDto, @Query('platform') platform?: string) {
    return this.svc.add(body.client_name, body.client_url, body.notes, parsePlatform(platform));
  }

  @Delete()
  clear(@Query('platform') platform?: string) {
    return this.svc.clear(parsePlatform(platform));
  }

  @Delete(':id')
  remove(@Param('id') id: string, @Query('platform') platform?: string) {
    return this.svc.removeById(id, parsePlatform(platform)).then(() => ({ id }));
  }
}
