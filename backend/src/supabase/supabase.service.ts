import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseClient, createClient } from '@supabase/supabase-js';

@Injectable()
export class SupabaseService {
  private readonly logger = new Logger(SupabaseService.name);
  private readonly _client: SupabaseClient;

  /**
   * Client is created in the constructor (not onModuleInit) so that other
   * services' onModuleInit hooks can rely on `this.supabase.client` being
   * ready. NestJS does not guarantee onModuleInit ordering across same-
   * depth services, which previously caused ProposalsService and
   * SettingsService to fire their boot logic against an undefined client.
   */
  constructor(private readonly config: ConfigService) {
    const url = this.config.get<string>('SUPABASE_URL');
    const key = this.config.get<string>('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) {
      this.logger.error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing.');
      throw new Error('Supabase env vars are not configured.');
    }
    this._client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.logger.log('Supabase client initialised.');
  }

  get client(): SupabaseClient {
    return this._client;
  }

  /**
   * No-op. The audit_logs table is deliberately not written to anymore —
   * the operator requested that no error messages or diagnostic events
   * land in the database. All call sites in the codebase still invoke
   * this method (so the public surface is unchanged), but the call does
   * nothing. Backend console logging via NestJS Logger continues to
   * surface the same events in stdout for ops visibility.
   *
   * Signature kept compatible with the existing call sites so we don't
   * have to touch every caller.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async log(
    _level: 'info' | 'warn' | 'error',
    _source: string,
    _message: string,
    _context?: Record<string, unknown>,
  ): Promise<void> {
    /* intentionally empty — see method doc */
  }
}
