import React from 'react';
import { createRoot } from 'react-dom/client';
import { VoiceRecorder } from '../../apps/web/src/app/admin/voice-recorder';
function Fixture() {
  const [file,setFile]=React.useState<File|null>(null);
  return <main><VoiceRecorder disabled={false} onRecorded={setFile}/><output>{file?.name || ''}</output></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
