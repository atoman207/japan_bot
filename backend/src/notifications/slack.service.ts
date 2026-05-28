import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { TaskRow } from '../tasks/tasks.service';
import { ProposalRow } from '../proposals/proposals.service';
import { findCategory } from '../scraper/categories';
import { type PlatformId } from '../platform/platform';

interface PlatformWebhooks {
  newTask: string;
  bidSent: string;
  label: string;
}

@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name);
  private readonly webhooks: Record<PlatformId, PlatformWebhooks>;

  constructor(private readonly config: ConfigService) {
    this.webhooks = {
      crowdworks: {
        newTask: this.config.get<string>('SLACK_WEBHOOK_URL')?.trim() || '',
        bidSent: this.config.get<string>('SLACK_BID_WEBHOOK_URL')?.trim() || '',
        label: 'CrowdWorks',
      },
      lancers: {
        newTask: this.config.get<string>('LANCERS_SLACK_WEBHOOK_URL')?.trim() || '',
        bidSent: this.config.get<string>('LANCERS_SLACK_BID_WEBHOOK_URL')?.trim() || '',
        label: 'Lancers',
      },
      coconala: {
        newTask: this.config.get<string>('COCONALA_SLACK_WEBHOOK_URL')?.trim() || '',
        bidSent: this.config.get<string>('COCONALA_SLACK_BID_WEBHOOK_URL')?.trim() || '',
        label: 'Coconala',
      },
    };
    for (const [id, wh] of Object.entries(this.webhooks)) {
      this.logger.log(
        `Slack ${id}: new-task=${maskUrl(wh.newTask)}, bid-sent=${maskUrl(wh.bidSent)}`,
      );
    }
  }

  private getWebhooks(platform?: PlatformId): PlatformWebhooks {
    return this.webhooks[platform ?? 'crowdworks'] ?? this.webhooks.crowdworks;
  }

  /**
   * Post one Slack message per newly-inserted task. The scraper only passes
   * us tasks that were genuinely new on this scrape cycle (filtered by
   * `external_id` not previously in the DB), so we trust the caller and
   * fire for every row in `tasks`. No additional time-window filter — that
   * was silently dropping notifications after restarts.
   *
   * Fire-and-forget: failures are logged but never thrown, so a Slack
   * outage cannot break the scrape. Uses Promise.allSettled so one bad
   * message can't poison the batch.
   */
  async notifyNewTasks(tasks: TaskRow[], platform?: PlatformId): Promise<void> {
    const wh = this.getWebhooks(platform);
    if (!wh.newTask) return;
    if (tasks.length === 0) return;

    this.logger.log(`Slack [${wh.label}]: notifying for ${tasks.length} new task(s)`);
    await Promise.allSettled(
      tasks.map((t) =>
        this.post(wh.newTask, this.buildPayload(t, wh.label), `task ${t.id}`),
      ),
    );
  }

  async notifyBidSent(task: TaskRow, proposal: ProposalRow, platform?: PlatformId): Promise<void> {
    const wh = this.getWebhooks(platform);
    if (!wh.bidSent) return;
    this.logger.log(`Slack [${wh.label}]: notifying bid sent for proposal ${proposal.id}`);
    await this.post(
      wh.bidSent,
      this.buildBidPayload(task, proposal, wh.label),
      `bid ${proposal.id}`,
    );
  }

  private async post(
    url: string,
    payload: Record<string, unknown>,
    label: string,
  ): Promise<void> {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        this.logger.warn(
          `Slack post failed for ${label}: ${res.status} ${res.statusText} ${body}`,
        );
        return;
      }
      this.logger.log(`Slack notified ${label}`);
    } catch (err) {
      this.logger.warn(
        `Slack post threw for ${label}: ${(err as Error).message}`,
      );
    }
  }

  private buildPayload(task: TaskRow, platformLabel = 'CrowdWorks'): Record<string, unknown> {
    const categoryLabel =
      (task.category_slug && findCategory(task.category_slug)?.label) ||
      task.category_slug ||
      '—';
    const priceText =
      task.price != null
        ? `¥${task.price.toLocaleString('ja-JP')}`
        : task.budget_text || '—';
    const clientName = task.client_name || '—';
    const avatarUrl = sanitizeAvatarForSlack(task.client_avatar_url);
    const title = task.title || '(no title)';
    const titleLine = task.url ? `<${task.url}|${title}>` : title;

    const fields = [
      { type: 'mrkdwn', text: `*Category*\n${categoryLabel}` },
      { type: 'mrkdwn', text: `*Price*\n${priceText}` },
      { type: 'mrkdwn', text: `*Client*\n${clientName}` },
    ];

    const sectionBlock: Record<string, unknown> = {
      type: 'section',
      text: { type: 'mrkdwn', text: `*[${platformLabel}] New task*\n${titleLine}` },
      fields,
    };
    if (avatarUrl) {
      sectionBlock.accessory = {
        type: 'image',
        image_url: avatarUrl,
        alt_text: clientName,
      };
    }

    return {
      text: `New task: ${title} — ${categoryLabel} · ${priceText} · ${clientName}`,
      blocks: [sectionBlock],
    };
  }

  private buildBidPayload(
    task: TaskRow,
    proposal: ProposalRow,
    platformLabel = 'CrowdWorks',
  ): Record<string, unknown> {
    const categoryLabel =
      (task.category_slug && findCategory(task.category_slug)?.label) ||
      task.category_slug ||
      '—';
    const clientName = task.client_name || '—';
    const avatarUrl = sanitizeAvatarForSlack(task.client_avatar_url);
    const projectUrl = task.url || '';
    const title = task.title || '(no title)';
    const projectLine = projectUrl ? `<${projectUrl}|${title}>` : title;
    // Listing-page price for the task itself.
    const listingPriceText =
      task.price != null
        ? `¥${task.price.toLocaleString('ja-JP')}`
        : task.budget_text || '—';
    // Bid amount actually sent on the wire (proposal.bid_amount). Falls back
    // to the listing price so the Slack message is never blank.
    const rawBid = proposal.bid_amount?.toString().trim();
    const numericBid = rawBid != null && rawBid !== '' ? Number(rawBid) : NaN;
    const bidText = Number.isFinite(numericBid)
      ? `¥${numericBid.toLocaleString('ja-JP')}`
      : rawBid || listingPriceText;
    // Wall-clock the bid landed at — useful for the operator scanning the
    // channel timeline (Slack already shows the message timestamp, but the
    // sent_at on the proposal row is the authoritative one).
    const sentAt = proposal.sent_at
      ? new Date(proposal.sent_at).toLocaleString('ja-JP', {
          timeZone: 'Asia/Tokyo',
        })
      : new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

    const fields = [
      { type: 'mrkdwn', text: `*Task*\n${title}` },
      { type: 'mrkdwn', text: `*Category*\n${categoryLabel}` },
      { type: 'mrkdwn', text: `*Listing price*\n${listingPriceText}` },
      { type: 'mrkdwn', text: `*Bid amount*\n${bidText}` },
      { type: 'mrkdwn', text: `*Client*\n${clientName}` },
      { type: 'mrkdwn', text: `*Sent at*\n${sentAt} JST` },
    ];

    const sectionBlock: Record<string, unknown> = {
      type: 'section',
      text: { type: 'mrkdwn', text: `*[${platformLabel}] Bid submitted*\n${projectLine}` },
      fields,
    };
    if (avatarUrl) {
      sectionBlock.accessory = {
        type: 'image',
        image_url: avatarUrl,
        alt_text: clientName,
      };
    }

    // Include the actual LLM-written bid text below the metadata so reviewers
    // can audit what was actually submitted without opening the dashboard.
    // Slack mrkdwn caps a single block at 3000 chars; truncate with an
    // ellipsis if the proposal is longer.
    const proposalBody = (proposal.content ?? '').trim();
    const proposalText = proposalBody.length > 2800
      ? proposalBody.slice(0, 2800) + '\n…(truncated)'
      : proposalBody;

    const blocks: Record<string, unknown>[] = [sectionBlock];
    if (proposalText) {
      blocks.push({ type: 'divider' });
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Proposal text*\n\`\`\`${proposalText}\`\`\`` },
      });
    }

    return {
      text: `Bid sent: ${title} — ${categoryLabel} · ${listingPriceText} · ${clientName} · bid ${bidText}`,
      blocks,
    };
  }
}

/**
 * Slack image blocks only accept http(s) URLs. CrowdWorks gives us a mix:
 *   - real CDN URLs (https://cw-img.s3.amazonaws.com/…)         ← keep
 *   - protocol-relative URLs (//cw-img.s3.amazonaws.com/…)      ← prefix https:
 *   - root-relative paths (/images/…)                            ← prefix host
 *   - data: SVG placeholders for clients with no avatar          ← drop
 * Anything else (empty, blob:, file:, etc.) is dropped so Slack falls back
 * to the bare section block instead of rejecting the whole message.
 */
function sanitizeAvatarForSlack(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('data:')) return undefined;
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('/')) return undefined;
  if (/^https?:\/\//i.test(s)) return s;
  return undefined;
}

/** Hide the secret token portion of a Slack webhook URL in startup logs. */
function maskUrl(url: string): string {
  // Slack webhooks look like https://hooks.slack.com/services/T0.../B0.../<secret>
  // We log everything up to the second-last segment so the team can verify
  // which channel is wired up, without leaking the token.
  const m = url.match(/^(https:\/\/hooks\.slack\.com\/services\/[^/]+\/[^/]+)\//);
  return m ? `${m[1]}/***` : url.slice(0, 40) + '...';
}
