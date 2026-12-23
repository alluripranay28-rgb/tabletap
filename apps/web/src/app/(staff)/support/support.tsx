'use client';

import { useCallback, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';
import {
  CATEGORIES,
  OPEN_STATUSES,
  PRIORITIES,
  type TicketMessage,
  type TicketRow,
} from './types';

type Props = {
  initialTickets: TicketRow[];
  canRaise: boolean;
  /** The platform's own view: replies go out as the platform and may be internal. */
  asPlatform: boolean;
};

/**
 * One component for both sides of the conversation.
 *
 * They differ in three things — who may raise a ticket, whether a reply can be
 * marked internal, and whether the restaurant's name is worth showing — and
 * in nothing else. Two components would be the same code twice, and the copy
 * that gets fixed is never the other one.
 */
export function SupportScreen({ initialTickets, canRaise, asPlatform }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [tickets, setTickets] = useState(initialTickets);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ ticketId: string; items: TicketMessage[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const { data } = await supabase
      .from('v_support_tickets')
      .select('*')
      .order('created_at', { ascending: false });
    if (data) setTickets(data as TicketRow[]);
  }, [supabase]);

  const loadMessages = useCallback(
    async (ticketId: string) => {
      // The restrictive policy on is_internal means a restaurant's own query
      // returns only the messages meant for it; nothing is filtered here.
      const { data } = await supabase
        .from('support_ticket_messages')
        .select('id, ticket_id, author_staff_id, author_admin_id, body, is_internal, created_at')
        .eq('ticket_id', ticketId)
        .order('created_at');
      setLoaded({ ticketId, items: (data ?? []) as TicketMessage[] });
    },
    [supabase],
  );

  /**
   * The conversation for one ticket, or nothing while a different one is
   * still loaded — so closing a panel and opening another never shows the
   * previous ticket's messages for a frame.
   */
  const messagesFor = useCallback(
    (ticketId: string) => (loaded?.ticketId === ticketId ? loaded.items : []),
    [loaded],
  );

  const call = useCallback(
    async (fn: string, args: Record<string, unknown>, success: string) => {
      setBusy(true);
      setMessage(null);
      const { error } = await supabase.rpc(fn, args);
      if (error) {
        setMessage({ tone: 'bad', text: error.message });
      } else {
        setMessage({ tone: 'ok', text: success });
        await refresh();
        if (openId) await loadMessages(openId);
      }
      setBusy(false);
    },
    [supabase, refresh, loadMessages, openId],
  );

  const toggle = useCallback(
    (ticketId: string) => {
      if (openId === ticketId) {
        setOpenId(null);
        return;
      }
      setOpenId(ticketId);
      void loadMessages(ticketId);
    },
    [openId, loadMessages],
  );

  const open = tickets.filter((t) => OPEN_STATUSES.has(t.status));
  const done = tickets.filter((t) => !OPEN_STATUSES.has(t.status));
  const unanswered = open.filter((t) => t.first_response_at === null);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">{asPlatform ? 'Support queue' : 'Support'}</h1>
        <p className="text-sm text-neutral-500">
          {open.length} open
          {asPlatform && unanswered.length > 0 ? ` · ${unanswered.length} never answered` : ''}
        </p>
      </header>

      {message ? (
        <p
          role="alert"
          className={`rounded-md px-3 py-2 text-sm ${
            message.tone === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'
          }`}
        >
          {message.text}
        </p>
      ) : null}

      {canRaise && !asPlatform ? (
        <NewTicket
          busy={busy}
          onRaise={(args) => call('raise_support_ticket', args, 'Sent. You will get a reply here.')}
        />
      ) : null}

      {open.length === 0 ? (
        <EmptyState
          title={asPlatform ? 'Nothing waiting' : 'No open tickets'}
          body={
            asPlatform
              ? 'Every restaurant is happy, or nobody has asked yet.'
              : canRaise
                ? 'Something broken or unclear? Ask above.'
                : 'Your manager or owner can raise one.'
          }
        />
      ) : (
        <ul className="space-y-2">
          {open.map((ticket) => (
            <TicketCard
              key={ticket.ticket_id}
              ticket={ticket}
              isOpen={openId === ticket.ticket_id}
              messages={messagesFor(ticket.ticket_id)}
              asPlatform={asPlatform}
              canReply={asPlatform || canRaise}
              busy={busy}
              onToggle={() => toggle(ticket.ticket_id)}
              onReply={(body, status, internal) =>
                call(
                  'reply_to_ticket',
                  {
                    p_ticket_id: ticket.ticket_id,
                    p_body: body,
                    p_status: status,
                    p_internal: internal,
                  },
                  internal ? 'Note saved.' : 'Reply sent.',
                )
              }
            />
          ))}
        </ul>
      )}

      {done.length > 0 ? (
        <Card title="Closed">
          <ul className="space-y-1 text-sm">
            {done.map((ticket) => (
              <li key={ticket.ticket_id}>
                <button
                  type="button"
                  onClick={() => toggle(ticket.ticket_id)}
                  className="flex w-full flex-wrap items-baseline gap-2 rounded px-1 py-1 text-left hover:bg-neutral-50"
                >
                  <span className="font-mono text-xs text-neutral-400">{ticket.ticket_number}</span>
                  <span className="min-w-0 flex-1 truncate">{ticket.subject}</span>
                  {asPlatform ? (
                    <span className="text-xs text-neutral-400">{ticket.restaurant_name}</span>
                  ) : null}
                  <Pill tone="neutral">{ticket.status}</Pill>
                </button>
                {openId === ticket.ticket_id ? (
                  <div className="mt-1 mb-2">
                    <Conversation messages={messagesFor(ticket.ticket_id)} asPlatform={asPlatform} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function TicketCard({
  ticket,
  isOpen,
  messages,
  asPlatform,
  canReply,
  busy,
  onToggle,
  onReply,
}: {
  ticket: TicketRow;
  isOpen: boolean;
  messages: TicketMessage[];
  asPlatform: boolean;
  canReply: boolean;
  busy: boolean;
  onToggle: () => void;
  onReply: (body: string, status: string | null, internal: boolean) => void;
}) {
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);

  // Whose turn it is comes from who wrote last, not from a status somebody
  // has to remember to set.
  const waitingOnPlatform =
    ticket.last_reply_from_platform === false || ticket.last_reply_from_platform === null;

  return (
    <li className="rounded-lg border border-neutral-200">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left" aria-expanded={isOpen}>
          <span className="font-mono text-xs text-neutral-400">{ticket.ticket_number}</span>
          <span className="ml-2 font-medium">{ticket.subject}</span>
          {asPlatform ? (
            <span className="ml-2 text-sm text-neutral-500">{ticket.restaurant_name}</span>
          ) : null}
        </button>

        {ticket.priority === 'urgent' || ticket.priority === 'high' ? (
          <Pill tone={ticket.priority === 'urgent' ? 'danger' : 'warn'}>{ticket.priority}</Pill>
        ) : null}

        {ticket.first_response_at === null ? (
          <Pill tone="warn">
            Waiting {formatMinutes(ticket.waiting_minutes ?? 0)} for a first reply
          </Pill>
        ) : (
          <Pill tone={waitingOnPlatform ? 'info' : 'neutral'}>
            {waitingOnPlatform ? 'With the platform' : 'With the restaurant'}
          </Pill>
        )}

        <span className="text-xs text-neutral-400">
          {ticket.message_count} message{ticket.message_count === 1 ? '' : 's'}
        </span>
      </div>

      {isOpen ? (
        <div className="space-y-3 border-t border-neutral-200 p-3">
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-500">
            <div>
              <dt className="inline">Raised </dt>
              <dd className="inline">
                {when(ticket.created_at)}
                {ticket.raised_by_name ? ` by ${ticket.raised_by_name}` : ''}
              </dd>
            </div>
            <div>
              <dt className="inline">About </dt>
              <dd className="inline">
                {CATEGORIES.find((c) => c.value === ticket.category)?.label ?? ticket.category}
              </dd>
            </div>
            {ticket.first_response_minutes !== null ? (
              <div>
                <dt className="inline">First answered in </dt>
                <dd className="inline">{formatMinutes(ticket.first_response_minutes)}</dd>
              </div>
            ) : null}
            {ticket.assigned_admin_name ? (
              <div>
                <dt className="inline">With </dt>
                <dd className="inline">{ticket.assigned_admin_name}</dd>
              </div>
            ) : null}
          </dl>

          <Conversation messages={messages} asPlatform={asPlatform} />

          {canReply ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!body.trim()) return;
                onReply(body.trim(), closing, internal);
                setBody('');
                setInternal(false);
                setClosing(null);
              }}
            >
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={3}
                placeholder={internal ? 'A note for the platform, not the restaurant' : 'Reply'}
                className={`w-full rounded-md border px-2 py-1.5 text-sm ${
                  internal ? 'border-amber-300 bg-amber-50' : 'border-neutral-300'
                }`}
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy || !body.trim()}
                  className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
                >
                  {internal ? 'Save note' : 'Send reply'}
                </button>

                {asPlatform ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setInternal((v) => !v)}
                      className={`rounded-md px-3 py-1.5 text-xs ${
                        internal
                          ? 'bg-amber-600 text-white'
                          : 'border border-neutral-300 text-neutral-600'
                      }`}
                    >
                      {internal ? 'Internal note' : 'Make it internal'}
                    </button>
                    {!internal ? (
                      <select
                        value={closing ?? ''}
                        onChange={(e) => setClosing(e.target.value || null)}
                        className="rounded-md border border-neutral-300 px-2 py-1.5 text-xs"
                        aria-label="Set status with this reply"
                      >
                        <option value="">Leave the status alone</option>
                        <option value="in_progress">Mark in progress</option>
                        <option value="resolved">Mark resolved</option>
                        <option value="closed">Close it</option>
                      </select>
                    ) : null}
                  </>
                ) : null}
              </div>

              {internal ? (
                <p className="text-xs text-amber-800">
                  The restaurant never sees this, and it does not answer them — an internal note
                  leaves the ticket where it is and does not start the response clock.
                </p>
              ) : null}
            </form>
          ) : (
            <p className="text-xs text-neutral-500">
              Your manager or owner can reply to this.
            </p>
          )}
        </div>
      ) : null}
    </li>
  );
}

function Conversation({ messages, asPlatform }: { messages: TicketMessage[]; asPlatform: boolean }) {
  if (messages.length === 0) {
    return <p className="text-sm text-neutral-400">Loading the conversation…</p>;
  }

  return (
    <ol className="space-y-2">
      {messages.map((m) => {
        const fromPlatform = m.author_admin_id !== null;
        // "Us" depends on which screen this is: the same message is ours on
        // one side and theirs on the other.
        const mine = asPlatform ? fromPlatform : !fromPlatform;
        return (
          <li
            key={m.id}
            className={`rounded-md px-3 py-2 text-sm ${
              m.is_internal
                ? 'border border-amber-300 bg-amber-50'
                : mine
                  ? 'bg-neutral-100'
                  : 'border border-neutral-200'
            }`}
          >
            <p className="mb-1 text-xs text-neutral-500">
              {m.is_internal ? 'Internal note · ' : ''}
              {fromPlatform ? 'TableTap support' : 'The restaurant'} · {when(m.created_at)}
            </p>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        );
      })}
    </ol>
  );
}

function NewTicket({
  busy,
  onRaise,
}: {
  busy: boolean;
  onRaise: (args: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TicketRow['category']>('technical');
  const [priority, setPriority] = useState<TicketRow['priority']>('normal');
  const [problem, setProblem] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white"
      >
        Ask for help
      </button>
    );
  }

  return (
    <Card title="What has gone wrong?">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!subject.trim()) {
            setProblem('One line on what it is about.');
            return;
          }
          setProblem(null);
          onRaise({
            p_subject: subject.trim(),
            p_description: description.trim() || subject.trim(),
            p_category: category,
            p_priority: priority,
          });
          setSubject('');
          setDescription('');
          setOpen(false);
        }}
      >
        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">In one line</span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Kitchen printer stops after the first chit"
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">
            What happens, and what you have already tried
          </span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          />
        </label>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">What kind of thing</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as TicketRow['category'])}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">How urgent</span>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as TicketRow['priority'])}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label} — {p.hint}
                </option>
              ))}
            </select>
          </label>
        </div>

        {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Send it
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
          >
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
