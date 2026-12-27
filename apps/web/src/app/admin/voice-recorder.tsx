'use client';

import { useEffect, useRef, useState } from 'react';
import { VOICE_EVENT_KEYS, VOICE_LANGUAGES, parseClipName } from '@tabletap/shared';

/** The microphone is opened only after the administrator explicitly starts recording. */
export function VoiceRecorder({ disabled, onRecorded }: { disabled: boolean; onRecorded: (file: File) => void }) {
  const [language, setLanguage] = useState('en');
  const [kind, setKind] = useState('event');
  const [key, setKey] = useState<string>(VOICE_EVENT_KEYS[0]);
  const [state, setState] = useState<'idle'|'starting'|'recording'>('idle');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (timer.current) clearTimeout(timer.current);
      if (recorder.current) { recorder.current.onstop = null; if (recorder.current.state !== 'inactive') recorder.current.stop(); }
      stream.current?.getTracks().forEach(t => t.stop());
    };
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  function stop() {
    if (timer.current) clearTimeout(timer.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }
  async function start() {
    setError('');
    const basename = language + '_' + kind + '_' + key.trim();
    const parsed = parseClipName(basename + '.webm');
    if (!parsed.ok) { setError(parsed.reason); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Recording is unavailable in this browser. Upload an audio file instead.'); return;
    }
    setState('starting');
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!live.current) { input.getTracks().forEach(t => t.stop()); return; }
      stream.current = input;
      const mime = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(input, mime ? { mimeType: mime } : {});
      recorder.current = r;
      const chunks: Blob[] = [];
      r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      r.onerror = () => { setError('Recording failed. Please retry or upload a file.'); stop(); };
      r.onstop = () => {
        input.getTracks().forEach(t => t.stop());
        recorder.current = null; stream.current = null;
        if (!live.current) return;
        setState('idle');
        const type = (r.mimeType || chunks[0]?.type || '').split(';')[0] || '';
        const ext = ({ 'audio/webm':'webm','audio/mp4':'mp4','audio/ogg':'ogg','audio/wav':'wav','audio/mpeg':'mp3' } as Record<string,string>)[type];
        if (!ext) { setError('Unsupported recording format. Upload MP3 or WAV instead.'); return; }
        const file = new File(chunks, basename + '.' + ext, { type });
        if (!file.size || file.size > 2 * 1024 * 1024) { setError('Recording is empty or exceeds 2 MB.'); return; }
        setPreview(URL.createObjectURL(file));
        onRecorded(file);
      };
      r.start();
      setState('recording');
      timer.current = setTimeout(stop, 29_000);
    } catch {
      stream.current?.getTracks().forEach(t => t.stop()); stream.current = null;
      if (live.current) { setState('idle'); setError('Microphone could not be opened. Check permission or upload a file.'); }
    }
  }
  const locked = disabled || state !== 'idle';
  return <div className="mt-4 rounded-lg border border-ink-200 p-3 space-y-2">
    <h3 className="text-sm font-medium">Record a clip</h3>
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="text-xs">Language<select disabled={locked} className="block w-full rounded-md border border-ink-200 p-2" value={language} onChange={e=>setLanguage(e.target.value)}>
        {VOICE_LANGUAGES.map(l=><option key={l} value={l}>{({en:'English',te:'Telugu',hi:'Hindi'} as Record<string,string>)[l] || l}</option>)}
      </select></label>
      <label className="text-xs">Clip type<select disabled={locked} className="block w-full rounded-md border border-ink-200 p-2" value={kind} onChange={e=>{setKind(e.target.value);setKey(e.target.value==='event'?VOICE_EVENT_KEYS[0]:e.target.value==='table'?'1':'default');}}>
        {['event','table','prefix','suffix'].map(k=><option key={k}>{k}</option>)}
      </select></label>
      <label className="text-xs">Clip key{kind==='event'?<select disabled={locked} className="block w-full rounded-md border border-ink-200 p-2" value={key} onChange={e=>setKey(e.target.value)}>{VOICE_EVENT_KEYS.map(k=><option key={k}>{k}</option>)}</select>:<input disabled={locked || kind!=='table'} className="block w-full rounded-md border border-ink-200 p-2" value={key} onChange={e=>setKey(e.target.value)} />}</label>
    </div>
    <button type="button" className="rounded-lg border border-ink-200 px-3 py-2 text-sm" disabled={disabled || state==='starting'} onClick={()=>state==='recording'?stop():void start()}>{state==='recording'?'Stop recording':state==='starting'?'Opening microphone…':'Start recording (max 29s)'}</button>
    {preview && <audio controls preload="none" src={preview} className="max-w-full" />}
    {error && <p role="alert" className="text-sm text-err">{error}</p>}
  </div>;
}
