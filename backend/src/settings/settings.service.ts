import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../supabase/supabase.service';

export interface AppSettings {
  id: number;
  auto_send_enabled: boolean;
  proposal_template: string;
  keywords_include: string[];
  keywords_exclude: string[];
  min_budget_jpy: number | null;
  max_proposals_day: number;
  updated_at: string;
}

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Apply env-level overrides at startup. AUTO_SEND_ENABLED in .env lets the
   * operator force auto-submit on without having to PATCH /api/settings or
   * touch Supabase directly. Only flips the flag when env explicitly says so.
   */
  async onModuleInit(): Promise<void> {
    try {
      const current = await this.get();

      // 1) Apply env-level auto-send override (so the operator can flip the
      //    whole pipeline on/off from .env without touching Supabase).
      const envFlag = this.config.get<string>('AUTO_SEND_ENABLED');
      const patch: Partial<AppSettings> = {};
      if (envFlag === 'true' || envFlag === 'false') {
        const target = envFlag === 'true';
        if (current.auto_send_enabled !== target) {
          patch.auto_send_enabled = target;
        }
      }

      // 2) Erase the legacy English boilerplate seeded by the original
      //    Supabase schema. Without this, the fallback path would still
      //    use it whenever the LLM had a bad day. We now never fall back,
      //    but we keep the field empty as a defense-in-depth measure.
      const legacyTemplate =
        'I would like to apply for this project. I have read the requirements and can deliver high quality work on schedule.';
      if (current.proposal_template === legacyTemplate) {
        patch.proposal_template = '';
      }

      if (Object.keys(patch).length > 0) {
        await this.update(patch);
        this.logger.log(`startup overrides applied: ${Object.keys(patch).join(', ')}`);
      }
    } catch (err) {
      this.logger.warn(`startup override failed: ${(err as Error).message}`);
    }
  }

  async get(): Promise<AppSettings> {
    const { data, error } = await this.supabase.client
      .from('settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      const { data: created, error: insErr } = await this.supabase.client
        .from('settings')
        .insert({ id: 1 })
        .select('*')
        .single();
      if (insErr) throw insErr;
      return created as AppSettings;
    }
    return data as AppSettings;
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const { id: _id, updated_at: _u, ...rest } = patch;
    const { data, error } = await this.supabase.client
      .from('settings')
      .update(rest)
      .eq('id', 1)
      .select('*')
      .single();
    if (error) throw error;
    return data as AppSettings;
  }
}
