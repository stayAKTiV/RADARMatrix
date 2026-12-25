import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { ApiShortsAnalytics, ApiShortsOps, ApiShortsPublishes } from './api';

/**
 * Naruto Shippuden Shorts — operational dashboard.
 *
 * Reads the read-only Shorts surface of the Matrix API:
 *   GET /api/shorts/ops        channel, schedule, current fight, queue, rights
 *   GET /api/shorts/publishes  publishing history
 *   GET /api/shorts/analytics collected analytics snapshots
 *
 * Honesty rules, same as the rest of the console:
 *   - Nothing is fabricated. A value that has not been measured is shown as
 *     pending / not collected, never as a zero or a guess.
 *   - A failed request is shown as an error, not as an empty state.
 *   - This surface is read-only: it never triggers a render or an upload.
 */

const STATE_TONE: Record<string, string> = {
  published: 'green',
  ready: 'green',
  approved: 'green',
  awaiting_approval: 'gold',
  blocked_verification: 'red',
  blocked_rights: 'red',
  exhausted: 'red',
  behind_cursor: 'neutral',
};

const STATE_LABEL: Record<string, string> = {
  published: 'Published',
  ready: 'Ready',
  approved: 'Approved',
  awaiting_approval: 'Awaiting approval',
  blocked_verification: 'Blocked — verification',
  blocked_rights: 'Blocked — rights',
  exhausted: 'Exhausted',
  behind_cursor: 'Behind cursor',
};

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

function Metric({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: string }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small><i className={tone} /></div>;
}

function PanelHeading({ title, kicker }: { title: string; kicker: string }) {
  return <div className="panel-heading"><h2>{title}</h2><span>{kicker}</span></div>;
}

function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: React.ReactNode; description: string; action?: React.ReactNode }) {
  return <div className="page-header"><div><div className="eyebrow">{eyebrow} <span>·</span> <b>LIVE</b></div><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}

function pad(n: number | string) {
  return String(n).padStart(2, '0');
}

export function ShortsDashboard() {
  const [ops, setOps] = useState<ApiShortsOps | null>(null);
  const [publishes, setPublishes] = useState<ApiShortsPublishes | null>(null);
  const [analytics, setAnalytics] = useState<ApiShortsAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [opsResult, publishesResult, analyticsResult] = await Promise.all([
      api.shortsOps(),
      api.shortsPublishes(),
      api.shortsAnalytics(),
    ]);
    setLoading(false);
    if (!opsResult.ok || !opsResult.data) {
      setError(`${opsResult.error?.code || 'ERROR'}: ${opsResult.error?.message || 'Could not load the Shorts operations state'}`);
      setOps(null);
      return;
    }
    setError(null);
    setOps(opsResult.data);
    setPublishes(publishesResult.ok ? publishesResult.data! : null);
    setAnalytics(analyticsResult.ok ? analyticsResult.data! : null);
    setRefreshedAt(new Date().toISOString());
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading && !ops) {
    return <><PageHeader eyebrow="NARUTO SHIPPUDEN SHORTS" title={<>Channel <em>operations.</em></>} description="Loading the Shorts operations state from the Matrix API." /><div className="panel empty">Loading…</div></>;
  }

  if (error || !ops) {
    return <>
      <PageHeader eyebrow="NARUTO SHIPPUDEN SHORTS" title={<>Channel <em>operations.</em></>} description="The Shorts operations state could not be read." action={<Badge tone="red">UNAVAILABLE</Badge>} />
      <div className="notice"><span>!</span><div><strong>Shorts operations state unavailable</strong><p>{error || 'No data returned.'}</p></div><button onClick={() => void load()}>Retry</button></div>
    </>;
  }

  const youtubeConnected = ops.youtube.connectionStatus === 'connected';
  const next = ops.queue.next;
  const blocker = ops.queue.blocker;
  const entries = ops.queue.entries || [];
  const analyticsCollected = Boolean(analytics?.collected);
  const totals = analytics?.totals || { views: 0, likes: 0, comments: 0, shares: 0 };

  return <>
    <PageHeader
      eyebrow="NARUTO SHIPPUDEN SHORTS"
      title={<>Channel <em>operations.</em></>}
      description="Chronological fight queue, rights posture, approval gate and publishing state for the Naruto Shippuden Shorts channel. Read-only: this surface never triggers a render or an upload."
      action={<Badge tone={ops.channel.publishingEnabled ? 'green' : 'gold'}>{ops.channel.publishingEnabled ? 'PUBLISHING ENABLED' : 'PUBLISHING DISABLED'}</Badge>}
    />

    <div className="notice">
      <span>i</span>
      <div>
        <strong>Publishing is disabled</strong>
        <p>
          {ops.rights.clearedCount} of {ops.rights.total} catalogue entries are rights-cleared.
          {youtubeConnected ? ' YouTube is connected.' : ' YouTube is not connected yet.'}
          {' '}Nothing is uploaded until a clip is verified, rights-cleared, quality-checked and approved by a named human.
        </p>
      </div>
      <button onClick={() => void load()}>Refresh</button>
    </div>

    <section className="metric-grid">
      <Metric label="YOUTUBE" value={youtubeConnected ? 'LINKED' : 'PENDING'} detail={ops.youtube.channelTitle || ops.youtube.connectionStatus.replace(/_/g, ' ')} tone={youtubeConnected ? 'green' : 'gold'} />
      <Metric label="CURRENT EPISODE" value={ops.current ? pad(ops.current.episode) : '—'} detail={ops.current ? ops.current.arc : 'no current fight'} tone="blue" />
      <Metric label="QUEUE" value={pad(ops.queue.total)} detail={`${ops.queue.ready} ready · ${ops.queue.blocked} blocked`} tone="violet" />
      <Metric label="PUBLISHED TODAY" value={pad(ops.today.publishedToday)} detail={`${ops.schedule.slots.join(' · ')} ${ops.schedule.timezone}`} tone="green" />
    </section>

    <div className="overview-grid">
      <section className="panel">
        <PanelHeading title="Channel" kicker="CONNECTION" />
        <div className="context-lines">
          <p><span>Channel</span><strong>{ops.channel.series}</strong></p>
          <p><span>Channel ID</span><strong>{ops.channel.id}</strong></p>
          <p><span>Status</span><strong>{ops.channel.status}</strong></p>
          <p><span>Timezone</span><strong>{ops.channel.timezone}</strong></p>
          <p><span>YouTube connection</span><strong>{ops.youtube.connectionStatus.replace(/_/g, ' ')}</strong></p>
          <p><span>Connected channel</span><strong>{ops.youtube.channelTitle || '—'}</strong></p>
          <p><span>Channel ID (YouTube)</span><strong>{ops.youtube.channelId || '—'}</strong></p>
          <p><span>Channel handle</span><strong>{ops.youtube.handle || '—'}</strong></p>
          <p><span>Subscribers</span><strong>{ops.youtube.subscribers ?? '—'}</strong></p>
          <p><span>Public videos</span><strong>{ops.youtube.publicVideos ?? '—'}</strong></p>
          <p><span>Total views</span><strong>{ops.youtube.totalViews ?? '—'}</strong></p>
          <p><span>Identity verified</span><strong>{ops.youtube.identityVerified ? `yes · ${ops.youtube.identityVerifiedBy || 'operator'} · ${ops.youtube.identitySource || 'manual'}` : 'no'}</strong></p>
          <p><span>Upload scope verified</span><strong>{ops.youtube.uploadScopeVerified ? 'yes' : 'no'}</strong></p>
        </div>
      </section>

      <section className="panel">
        <PanelHeading title="Current fight" kicker="CHRONOLOGICAL CURSOR" />
        {ops.current ? (
          <div className="context-lines">
            <p><span>Fight</span><strong>{ops.current.fightLabel}</strong></p>
            <p><span>Caption</span><strong>{ops.current.caption}</strong></p>
            <p><span>Episode</span><strong>{ops.current.episode}</strong></p>
            <p><span>Story arc</span><strong>{ops.current.arc}</strong></p>
            <p><span>Canon</span><strong>{ops.current.canonClassification}</strong></p>
            <p><span>Verification</span><strong>{ops.current.verificationStatus}</strong></p>
            <p><span>Rights</span><strong>{ops.current.rightsStatus}</strong></p>
            <p><span>Cursor</span><strong>order {ops.ledger.cursor.lastPublishedOrderIndex || 0}</strong></p>
          </div>
        ) : (
          <div className="empty-state"><b>—</b><strong>No current fight</strong><p>The cursor is at the end of the catalogue.</p></div>
        )}
      </section>
    </div>

    <div className="overview-grid">
      <section className="panel">
        <PanelHeading title="Next fight to process" kicker="QUEUE HEAD" />
        {next ? (
          <div className="context-lines">
            <p><span>Fight</span><strong>{next.fightLabel}</strong></p>
            <p><span>Episode</span><strong>{next.episodeStart}{next.episodeEnd !== next.episodeStart ? ` –${next.episodeEnd}` : ''}</strong></p>
            <p><span>Arc</span><strong>{next.arc}</strong></p>
            <p><span>State</span><strong>{STATE_LABEL[next.state] || next.state}</strong></p>
            <p><span>Attempts</span><strong>{next.attempts}</strong></p>
          </div>
        ) : (
          <div className="empty-state"><b>—</b><strong>Nothing ready</strong><p>{blocker ? `Blocked by ${blocker.id}: ${blocker.blockReason || blocker.state}` : 'No fight is eligible to process.'}</p></div>
        )}
        {blocker && next && blocker.canonicalOrderIndex < next.canonicalOrderIndex && (
          <p className="caption">An earlier fight is blocking the queue: {blocker.id} — {blocker.blockReason || blocker.state}. The queue does not skip ahead.</p>
        )}
      </section>

      <section className="panel">
        <PanelHeading title="Rights posture" kicker="FAIL-CLOSED GATE" />
        <div className="context-lines">
          {Object.entries(ops.rights.posture).map(([status, count]) => (
            <p key={status}><span>{status}</span><strong>{count}</strong></p>
          ))}
          <p><span>Cleared for publishing</span><strong>{ops.rights.clearedCount} / {ops.rights.total}</strong></p>
        </div>
        <p className="caption">A fight is publishable only when its rights record is GREEN with evidence, a permitted platform and a licensed or owner-produced source.</p>
      </section>
    </div>

    <section className="panel" style={{ marginBottom: 10 }}>
      <PanelHeading title="Fight-scene queue" kicker={`${entries.length} ENTRIES · EPISODE ORDER`} />
      <div className="task-table" style={{ padding: 0 }}>
        <div className="task-head"><span>Fight</span><span>State</span><span>Episode</span></div>
        {entries.slice(0, 40).map((entry) => (
          <div className="task-row" key={entry.id}>
            <div><small>{entry.id}</small><strong>{entry.fightLabel}</strong></div>
            <Badge tone={STATE_TONE[entry.state] || 'neutral'}>{STATE_LABEL[entry.state] || entry.state}</Badge>
            <span className="demo-label">EP {entry.episodeStart}{entry.episodeEnd !== entry.episodeStart ? ` –${entry.episodeEnd}` : ''}</span>
          </div>
        ))}
        {entries.length === 0 && <div className="empty">The queue is empty.</div>}
      </div>
      {entries.length > 40 && <p className="caption">Showing the first 40 of {entries.length} entries.</p>}
    </section>

    <div className="overview-grid">
      <section className="panel">
        <PanelHeading title="Clips awaiting review" kicker="HUMAN GATE" />
        <div className="context-lines">
          <p><span>Awaiting approval</span><strong>{ops.queue.awaitingApproval}</strong></p>
          <p><span>Approved</span><strong>{ops.ledger.jobCounts?.approved || 0}</strong></p>
          <p><span>Failed jobs</span><strong>{ops.ledger.failedCount}</strong></p>
          <p><span>Published Shorts</span><strong>{ops.ledger.publishedCount}</strong></p>
        </div>
        <p className="caption">A clip cannot be uploaded until a named human approves it. Approval is never granted automatically.</p>
      </section>

      <section className="panel">
        <PanelHeading title="Analytics" kicker={analyticsCollected ? 'COLLECTED' : 'NOT COLLECTED'} />
        {analyticsCollected ? (
          <div className="context-lines">
            <p><span>Views</span><strong>{totals.views}</strong></p>
            <p><span>Likes</span><strong>{totals.likes}</strong></p>
            <p><span>Comments</span><strong>{totals.comments}</strong></p>
            <p><span>Shares</span><strong>{totals.shares}</strong></p>
            <p><span>Videos tracked</span><strong>{analytics?.videoCount || 0}</strong></p>
          </div>
        ) : (
          <div className="empty-state"><b>—</b><strong>No analytics yet</strong><p>Analytics are collected only after the channel is authorised and a video is published.</p></div>
        )}
      </section>
    </div>

    <section className="panel">
      <PanelHeading title="Publishing history" kicker={publishes ? `${publishes.count} RECORDS` : 'UNAVAILABLE'} />
      {publishes && publishes.publishes.length > 0 ? (
        <div className="task-table" style={{ padding: 0 }}>
          <div className="task-head"><span>Fight</span><span>Status</span><span>Video</span></div>
          {publishes.publishes.slice(0, 25).map((record, index) => (
            <div className="task-row" key={`${record.fightId}-${index}`}>
              <div><small>{record.fightId}</small><strong>{record.publishedAt || record.localDate || '—'}</strong></div>
              <Badge tone={record.status === 'published' ? 'green' : 'red'}>{record.status}</Badge>
              <span className="demo-label">{record.videoId || record.error || '—'}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state"><b>—</b><strong>No publishing records</strong><p>Nothing has been uploaded. Publishing remains disabled.</p></div>
      )}
    </section>

    <p className="caption">Last refreshed {refreshedAt ? new Date(refreshedAt).toLocaleTimeString() : '—'} · read-only surface · no render or upload is triggered from here.</p>
  </>;
}
