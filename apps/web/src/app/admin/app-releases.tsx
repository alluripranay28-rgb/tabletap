'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Publishing the staff Android app.
 *
 * The file goes straight from this browser to storage rather than through
 * a Node route: an APK is tens of megabytes, and putting a server process
 * in the middle buys nothing. It is safe because the storage policy in
 * 0051 requires app.is_platform_admin() — the same check that lets this
 * page load at all, enforced where it cannot be skipped.
 *
 * Uploading and publishing are separate. A build is put up, looked at, and
 * then handed to every restaurant on the platform; conflating the two
 * means a wrong file is live the instant it finishes uploading. Unpublish
 * rather than delete, so what was once offered stays on the record.
 */

export type ReleaseRow = {
  id: string;
  platform: string;
  version_name: string;
  version_code: number;
  file_url: string;
  file_size_bytes: number | null;
  release_notes: string | null;
  is_published: boolean;
  published_at: string | null;
  created_at: string;
};

export function AppReleases({ releases, adminId }: { releases: ReleaseRow[]; adminId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState('');
  const [notes, setNotes] = useState('');

  const live = releases.find((r) => r.is_published) ?? null;

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);

    if (!file) return setProblem('Choose the .apk first.');
    const code = Number(versionCode);
    if (!Number.isInteger(code) || code < 1) {
      return setProblem('The version code is a whole number that goes up with every build.');
    }
    if (!versionName.trim()) return setProblem('Give it a version name, such as 1.0.0.');

    setBusy('upload');
    try {
      const supabase = createClient();
      // The version code is in the path, so two builds never collide and
      // a device can be pointed at an exact build when something is wrong.
      const path = `android/tabletap-staff-${code}.apk`;

      setProgress('Uploading…');
      const { error: uploadFailed } = await supabase.storage
        .from('app-releases')
        .upload(path, file, {
          upsert: true,
          contentType: 'application/vnd.android.package-archive',
          cacheControl: '3600',
        });
      if (uploadFailed) throw uploadFailed;

      const { data: url } = supabase.storage.from('app-releases').getPublicUrl(path);

      setProgress('Recording the release…');
      const { error: insertFailed } = await supabase.from('app_releases').upsert(
        {
          platform: 'android',
          version_name: versionName.trim(),
          version_code: code,
          file_url: url.publicUrl,
          file_size_bytes: file.size,
          release_notes: notes.trim() || null,
          is_published: false,
          uploaded_by: adminId,
        },
        { onConflict: 'platform,version_code' },
      );
      if (insertFailed) throw insertFailed;

      setFile(null);
      setVersionName('');
      setVersionCode('');
      setNotes('');
      setOpen(false);
      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  async function setPublished(row: ReleaseRow, published: boolean) {
    if (published && !window.confirm(
      `Hand version ${row.version_name} to every restaurant on the platform?`,
    )) return;

    setBusy(row.id);
    setProblem(null);
    try {
      const supabase = createClient();
      // One published build per platform: publishing this one retires the
      // rest, so the account page never has to choose between two.
      if (published) {
        const { error } = await supabase
          .from('app_releases')
          .update({ is_published: false, published_at: null })
          .eq('platform', row.platform)
          .eq('is_published', true);
        if (error) throw error;
      }

      const { error } = await supabase
        .from('app_releases')
        .update({ is_published: published, published_at: published ? new Date().toISOString() : null })
        .eq('id', row.id);
      if (error) throw error;

      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not change that.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mt-6 rounded-xl border border-ink-200 bg-white p-5">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink-900">Staff Android app</h2>
          <p className="mt-1 max-w-prose text-sm text-ink-500">
            Owners and staff see a download button on their account page. It stays inactive until a
            build is published here.
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ring-1 ${
            live ? 'bg-green-50 text-green-900 ring-green-200' : 'bg-ink-50 text-ink-500 ring-ink-200'
          }`}
        >
          {live ? `Live · ${live.version_name}` : 'Nothing published'}
        </span>
      </header>

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-medium text-[var(--on-action)]
                   transition-colors hover:bg-ink-800"
      >
        {open ? 'Cancel' : 'Upload a build'}
      </button>

      {problem ? (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</p>
      ) : null}

      {open ? (
        <form onSubmit={upload} className="mt-4 space-y-3 border-t border-ink-200 pt-4
                                           motion-safe:animate-[fadeIn_200ms_ease-out]">
          <label className="block">
            <span className="block text-sm text-ink-700">The .apk file</span>
            <input
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                         file:mr-3 file:rounded-md file:border-0 file:bg-ink-100 file:px-3 file:py-1.5
                         file:text-sm file:text-ink-800"
            />
            {file ? (
              <span className="mt-1 block text-xs text-ink-400">
                {file.name} · {(file.size / 1_048_576).toFixed(1)} MB
              </span>
            ) : null}
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="block text-sm text-ink-700">Version name</span>
              <span className="mb-1 block text-xs text-ink-400">What a person reads, e.g. 1.0.0</span>
              <input
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                className="w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                           outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
              />
            </label>
            <label className="block">
              <span className="block text-sm text-ink-700">Version code</span>
              <span className="mb-1 block text-xs text-ink-400">A whole number, higher every build</span>
              <input
                inputMode="numeric"
                value={versionCode}
                onChange={(e) => setVersionCode(e.target.value.replace(/[^0-9]/g, ''))}
                className="w-full rounded-lg border border-ink-200 px-3 py-2 text-sm tabular-nums
                           outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
              />
            </label>
          </div>

          <label className="block">
            <span className="block text-sm text-ink-700">What changed</span>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                         outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
            />
          </label>

          <button
            type="submit"
            disabled={busy === 'upload'}
            className="pressable w-full rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-medium text-[var(--on-action)]
                       transition-colors hover:bg-ink-800 disabled:opacity-50 sm:w-auto"
          >
            {progress ?? 'Upload'}
          </button>
          <p className="text-xs text-ink-400">
            Uploading does not hand it out. Publish it below when you are satisfied with it.
          </p>
        </form>
      ) : null}

      {releases.length > 0 ? (
        <ul className="mt-5 divide-y divide-ink-100 border-t border-ink-200">
          {releases.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink-900">
                  {r.version_name}{' '}
                  <span className="text-xs font-normal text-ink-400">build {r.version_code}</span>
                </p>
                <p className="text-xs text-ink-400">
                  {r.file_size_bytes ? `${(Number(r.file_size_bytes) / 1_048_576).toFixed(1)} MB · ` : ''}
                  {new Date(r.created_at).toLocaleDateString('en-IN')}
                </p>
                {r.release_notes ? (
                  <p className="mt-0.5 line-clamp-2 text-xs text-ink-500">{r.release_notes}</p>
                ) : null}
              </div>

              {r.is_published ? (
                <span className="rounded-full bg-green-50 px-2.5 py-1 text-xs font-medium text-green-900 ring-1 ring-green-200">
                  Live
                </span>
              ) : null}

              <a
                href={r.file_url}
                download
                className="rounded-lg border border-ink-300 px-3 py-1.5 text-xs
                           transition-colors hover:bg-ink-50"
              >
                Download
              </a>
              <button
                type="button"
                disabled={busy === r.id}
                onClick={() => void setPublished(r, !r.is_published)}
                className={`rounded-lg px-3 py-1.5 text-xs transition-colors disabled:opacity-50 ${
                  r.is_published
                    ? 'border border-ink-300 hover:bg-ink-50'
                    : 'bg-ink-900 text-white hover:bg-ink-800'
                }`}
              >
                {busy === r.id ? '…' : r.is_published ? 'Unpublish' : 'Publish'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
