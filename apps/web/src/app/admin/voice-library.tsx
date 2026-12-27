'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  VOICE_LANGUAGES,
  clipStoragePath,
  describeClip,
  parseClipName,
  type ParsedClipName,
} from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { VoiceRecorder } from './voice-recorder';

/**
 * The shared voice clip library.
 *
 * Bulk by default, because the realistic unit of work is a recording
 * session, not a clip: somebody sits down and records twenty table
 * numbers and twenty events in Telugu, and then has ninety files. A
 * screen that takes them one at a time, with three dropdowns each, is a
 * screen on which that library never gets finished.
 *
 * So the file name carries the fields — te_table_4.mp3,
 * te_event_item.ready.mp3 — and this reads them. Every file is shown
 * with what was read out of it BEFORE anything uploads, because a clip
 * filed under the wrong event plays the wrong sentence out loud in
 * somebody's dining room, and that mistake is found by a confused waiter
 * rather than by anyone looking at this page.
 *
 * Files that do not parse are listed with the reason and skipped. They do
 * not block the rest: nineteen good files should not wait on one typo.
 */

export type ClipRow = {
  id: string;
  kind: string;
  language: string;
  clip_key: string;
  audio_url: string;
  transcript: string | null;
  is_active: boolean;
};

type Staged = {
  file: File;
  parsed: ParsedClipName;
};

export function VoiceLibrary({ clips, adminId }: { clips: ClipRow[]; adminId: string | null }) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const input = useRef<HTMLInputElement>(null);

  const [staged, setStaged] = useState<Staged[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [language, setLanguage] = useState<string>('all');

  const usable = staged.filter((s) => s.parsed.ok);
  const rejected = staged.filter((s) => !s.parsed.ok);

  const take = useCallback((files: FileList | null) => {
    setDone(null);
    setProblem(null);
    if (!files) return;
    setStaged(
      Array.from(files).map((file) => ({
        // webkitRelativePath is set when a whole folder is chosen, and it
        // is what carries the folder name the parser has to strip.
        parsed: parseClipName(
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
        ),
        file,
      })),
    );
  }, []);

  const upload = useCallback(async () => {
    if (!usable.length || !adminId) return;
    setBusy(true);
    setProblem(null);
    setDone(null);

    let stored = 0;
    for (const [index, item] of usable.entries()) {
      if (!item.parsed.ok) continue;
      setProgress(`${index + 1} of ${usable.length}: ${item.file.name}`);

      const extension = (item.file.name.split('.').pop() ?? 'mp3').toLowerCase();
      const path = clipStoragePath(item.parsed, extension);

      const { error: uploadFailed } = await supabase.storage
        .from('voice-clips')
        // upsert, because re-recording a clip and uploading it again is
        // the normal way this library improves. The row is upserted to
        // match, on the same (kind, language, clip_key) the table is
        // unique on.
        .upload(path, item.file, { upsert: true, cacheControl: '60', contentType: item.file.type.split(';')[0] || 'audio/mpeg' });

      if (uploadFailed) {
        setProblem(`${item.file.name}: ${uploadFailed.message}`);
        break;
      }

      const {
        data: { publicUrl },
      } = supabase.storage.from('voice-clips').getPublicUrl(path);

      const { error: rowFailed } = await supabase.from('voice_clips').upsert(
        {
          kind: item.parsed.kind,
          language: item.parsed.language,
          clip_key: item.parsed.clipKey,
          audio_url: publicUrl,
          transcript: describeClip(item.parsed),
          is_active: true,
          uploaded_by: adminId,
        },
        { onConflict: 'kind,language,clip_key' },
      );

      if (rowFailed) {
        setProblem(`${item.file.name}: ${rowFailed.message}`);
        break;
      }
      stored += 1;
    }

    setProgress(null);
    setBusy(false);
    if (stored) {
      setDone(`${stored} clip${stored === 1 ? '' : 's'} stored.`);
      setStaged([]);
      if (input.current) input.current.value = '';
      router.refresh();
    }
  }, [usable, adminId, supabase, router]);

  const toggle = useCallback(
    async (clip: ClipRow) => {
      setBusy(true);
      const { error } = await supabase
        .from('voice_clips')
        .update({ is_active: !clip.is_active })
        .eq('id', clip.id);
      setBusy(false);
      if (error) setProblem(error.message);
      else router.refresh();
    },
    [supabase, router],
  );

  const shown = language === 'all' ? clips : clips.filter((c) => c.language === language);
  const byLanguage = clips.reduce<Record<string, number>>((count, clip) => {
    count[clip.language] = (count[clip.language] ?? 0) + 1;
    return count;
  }, {});

  return (
    <section className="surface rounded-xl border border-ink-200 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-ink-900">Voice clips</h2>
        <p className="text-xs text-ink-500">
          {clips.length} in the library
          {Object.keys(byLanguage).length > 0 && (
            <>
              {' · '}
              {Object.entries(byLanguage)
                .map(([code, n]) => `${code} ${n}`)
                .join(', ')}
            </>
          )}
        </p>
      </div>

      <p className="mt-1 text-xs text-ink-500">
        Name each file <code className="rounded bg-ink-100 px-1">language_kind_key</code> — for example{' '}
        <code className="rounded bg-ink-100 px-1">te_table_4.mp3</code> or{' '}
        <code className="rounded bg-ink-100 px-1">te_event_item.ready.mp3</code>. Choose a whole folder
        at once; the names are read before anything is uploaded.
      </p>

      {!adminId && (
        <p className="mt-3 rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn ring-1 ring-warn-soft">
          Only a Super Admin can add or change clips.
        </p>
      )}

      <div className="mt-3">
        <input
          ref={input}
          type="file"
          multiple
          accept="audio/*"
          disabled={!adminId || busy}
          onChange={(event) => take(event.target.files)}
          className="pressable block w-full text-sm text-ink-600 file:mr-3 file:rounded-lg file:border-0
                     file:bg-[var(--action)] file:px-3 file:py-2 file:text-sm file:text-[var(--on-action)]
                     disabled:opacity-50"
        />
      </div>

      {adminId && <VoiceRecorder disabled={busy} onRecorded={file => {
        setDone(null); setProblem(null);
        setStaged(old => [...old.filter(s => s.file.name !== file.name), { file, parsed: parseClipName(file.name) }]);
      }} />}

      {staged.length > 0 && (
        <div className="mt-3 rounded-lg border border-ink-150 p-3">
          <p className="text-xs font-medium text-ink-700">
            {usable.length} ready{rejected.length > 0 && `, ${rejected.length} skipped`}
          </p>

          <ul className="mt-2 max-h-56 space-y-1 overflow-auto text-xs">
            {staged.map((item, index) => (
              <li
                key={`${item.file.name}-${index}`}
                className={item.parsed.ok ? 'text-ink-700' : 'text-err'}
              >
                <span className="font-mono">{item.file.name}</span>
                {' — '}
                {item.parsed.ok
                  ? `${item.parsed.language} · ${item.parsed.kind} · ${item.parsed.clipKey}`
                  : item.parsed.reason}
              </li>
            ))}
          </ul>

          <button
            type="button"
            onClick={upload}
            disabled={busy || !usable.length || !adminId}
            className="pressable mt-3 rounded-lg bg-[var(--action)] px-3 py-2 text-sm font-medium text-[var(--on-action)]
                       transition-opacity disabled:opacity-50"
          >
            {busy ? 'Uploading…' : `Upload ${usable.length}`}
          </button>
        </div>
      )}

      {progress && <p className="mt-2 text-xs text-ink-500">{progress}</p>}
      {problem && (
        <p className="mt-2 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {problem}
        </p>
      )}
      {done && (
        <p className="mt-2 rounded-lg bg-ok-tint px-3 py-2 text-sm text-ok ring-1 ring-ok-soft">
          {done}
        </p>
      )}

      {clips.length > 0 && (
        <>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLanguage('all')}
              className={`rounded-md px-2 py-1 text-xs ${
                language === 'all' ? 'bg-ink-900 text-ink-50' : 'bg-ink-100 text-ink-700'
              }`}
            >
              All
            </button>
            {VOICE_LANGUAGES.filter((code) => byLanguage[code]).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLanguage(code)}
                className={`rounded-md px-2 py-1 text-xs ${
                  language === code ? 'bg-ink-900 text-ink-50' : 'bg-ink-100 text-ink-700'
                }`}
              >
                {code}
              </button>
            ))}
          </div>

          <ul className="mt-3 divide-y divide-ink-100">
            {shown.map((clip) => (
              <li key={clip.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="w-10 shrink-0 text-xs text-ink-500">{clip.language}</span>
                <span className="w-14 shrink-0 text-xs text-ink-500">{clip.kind}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink-900">{clip.clip_key}</span>
                {/* The only way to know a clip is the right clip. */}
                <audio controls preload="none" src={clip.audio_url} className="h-8 max-w-56" />
                <button
                  type="button"
                  onClick={() => toggle(clip)}
                  disabled={busy || !adminId}
                  className={`shrink-0 rounded-md px-2 py-1 text-xs ${
                    clip.is_active
                      ? 'bg-ok-soft text-ok'
                      : 'bg-ink-100 text-ink-600'
                  }`}
                >
                  {clip.is_active ? 'On' : 'Off'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
