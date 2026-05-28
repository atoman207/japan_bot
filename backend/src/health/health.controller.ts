import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../supabase/supabase.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  async check() {
    const started = Date.now();
    // Use a non-HEAD read so PostgREST's schema-cache errors surface
    // (HEAD returns null data and no error when the table is missing).
    const { error, count } = await this.supabase.client
      .from('tasks')
      .select('id', { count: 'exact' })
      .limit(1);

    const openaiKey = this.config.get<string>('OPENAI_API_KEY');

    return {
      status: error ? 'degraded' : 'ok',
      uptime_ms: process.uptime() * 1000,
      latency_ms: Date.now() - started,
      supabase: error
        ? { ok: false, error: error.message, hint: 'Apply supabase/schema.sql in the Supabase SQL editor.' }
        : { ok: true, tasks: count ?? 0 },
      openai_configured: !!(openaiKey && openaiKey.trim().length > 0),
      timestamp: new Date().toISOString(),
    };
  }
}
