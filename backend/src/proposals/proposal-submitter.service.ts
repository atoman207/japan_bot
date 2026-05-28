import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import { CrowdworksService, SubmitResult } from '../crowdworks/crowdworks.service';
import { TasksService } from '../tasks/tasks.service';
import { ProposalsService } from './proposals.service';
import { SupabaseService } from '../supabase/supabase.service';
import { SlackService } from '../notifications/slack.service';
import { type PlatformId } from '../platform/platform';

@Injectable()
export class ProposalSubmitterService {
  private readonly logger = new Logger(ProposalSubmitterService.name);

  constructor(
    private readonly proposalsSvc: ProposalsService,
    private readonly tasksSvc: TasksService,
    private readonly crowdworks: CrowdworksService,
    private readonly supabase: SupabaseService,
    private readonly slack: SlackService,
  ) {}

  async submit(proposalId: string, platform?: PlatformId): Promise<SubmitResult & { proposalId: string }> {
    this.logger.log(`submit(${proposalId}) START`);
    const proposal = await this.proposalsSvc.findById(proposalId, platform);
    if (!proposal) throw new NotFoundException(`proposal ${proposalId} not found`);
    const task = await this.tasksSvc.findById(proposal.task_id, platform);
    this.logger.log(
      `submit(${proposalId}): task=${task.id} status=${proposal.status} ` +
        `model=${proposal.model} chars=${(proposal.content ?? '').length} ` +
        `llm_generated=${(proposal.metadata as any)?.llm_generated}`,
    );

    if (proposal.status === 'sent') {
      this.logger.log(`submit(${proposalId}): already sent — skipping`);
      return { proposalId, ok: true, message: 'already sent' };
    }

    // Block sending a proposal that the LLM failed to generate. The draft
    // is just the static boilerplate template and would embarrass the user
    // on CrowdWorks. Operator must Regenerate first.
    //
    // Two signals trigger the block:
    //   1. Explicit status `failed_generation` (set by the new generator)
    //   2. Explicit metadata.llm_generated === false (belt-and-braces)
    // Historical drafts (no metadata flag) fall through — the wire-layer
    // boilerplate check in CrowdworksService.submitBid catches those if the
    // content is actually the template.
    if (proposal.status === 'failed_generation') {
      this.logger.warn(`submit(${proposalId}): BLOCKED — status=failed_generation`);
      return {
        proposalId,
        ok: false,
        message:
          'proposal text was not LLM-generated (template fallback). Regenerate before sending.',
      };
    }
    const llmGenerated = (proposal.metadata as any)?.llm_generated;
    if (llmGenerated === false) {
      this.logger.warn(`submit(${proposalId}): BLOCKED — metadata.llm_generated=false`);
      return {
        proposalId,
        ok: false,
        message:
          'this proposal is the template fallback, not an OpenAI-generated bid. Regenerate before sending.',
      };
    }

    // Task-level duplicate guard: even if this specific proposal is still a
    // draft, refuse to send if ANY proposal for the same task has already
    // been submitted. Survives restarts because it queries Supabase.
    const { data: priorSent, error: priorErr } = await this.supabase.client
      .from('proposals')
      .select('id, sent_at')
      .eq('task_id', proposal.task_id)
      .eq('status', 'sent')
      .neq('id', proposal.id)
      .limit(1);
    if (priorErr) {
      this.logger.warn(`duplicate-bid check failed for task ${proposal.task_id}: ${priorErr.message}`);
    } else if (priorSent && priorSent.length > 0) {
      // Mark this draft so it never gets retried by auto-send either.
      await this.proposalsSvc.update(proposal.id, {
        status: 'skipped_duplicate',
        metadata: {
          ...(proposal.metadata ?? {}),
          duplicate_of: priorSent[0].id,
          duplicate_skipped_at: new Date().toISOString(),
        },
      }).catch((err) => this.logger.warn(`could not mark duplicate: ${(err as Error).message}`));
      return {
        proposalId,
        ok: false,
        message: `task already bid on (proposal ${priorSent[0].id})`,
      };
    }

    if (!this.crowdworks.isConfigured()) {
      this.logger.error(
        `submit(${proposalId}): BLOCKED — CrowdWorks credentials missing in .env`,
      );
      return {
        proposalId,
        ok: false,
        message: 'CrowdWorks credentials missing — set CROWDWORKS_EMAIL/PASSWORD in backend/.env',
      };
    }

    this.logger.log(`submit(${proposalId}): handing off to Playwright (task ${task.id})`);
    const result = await this.crowdworks.submitBid(task, proposal);
    this.logger.log(`submit(${proposalId}): wire result ok=${result.ok} ${result.message}`);

    if (result.ok) {
      // Don't persist the CrowdWorks response message; status + sent_at
      // are sufficient to record "this bid landed". Free-form message text
      // is kept out of Supabase per the no-error-messages-in-DB policy.
      const updated = await this.proposalsSvc.update(proposal.id, {
        status: 'sent',
        sent_at: new Date().toISOString(),
        metadata: proposal.metadata ?? null,
      });

      // Mark the external_id as 'sent' in seen_tasks so even if tasks/proposals
      // rows are later pruned, the next scrape can never re-bill this listing.
      if (task.external_id) {
        await this.supabase.client
          .from('seen_tasks')
          .upsert(
            {
              external_id: task.external_id,
              outcome: 'sent',
              proposal_id: proposal.id,
            },
            { onConflict: 'external_id' },
          )
          .then(({ error }) => {
            if (error)
              this.logger.warn(`seen_tasks sent-mark failed: ${error.message}`);
          });
      }

      // Fire-and-forget Slack notification — never blocks the response and
      // never throws back into this method.
      void this.slack
        .notifyBidSent(task, updated)
        .catch((err) =>
          this.logger.warn(
            `slack bid-sent notify failed for ${proposal.id}: ${(err as Error).message}`,
          ),
        );
    } else {
      // Mark the proposal as 'failed' but do NOT persist the error message
      // or any failure metadata in the DB. Error context lives only in the
      // backend console log (the next line). The auto-bid list will still
      // show 'failed' as the status so the operator knows it didn't send,
      // but the diagnostic details are not stored in Supabase.
      this.logger.error(
        `submit(${proposalId}) wire failure (NOT persisted to DB): ${result.message}`,
      );
      await this.proposalsSvc.update(proposal.id, {
        status: 'failed',
        metadata: proposal.metadata ?? null,
      });
    }

    return { proposalId, ...result };
  }
}
