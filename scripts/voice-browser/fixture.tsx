import React from 'react';
import { createRoot } from 'react-dom/client';
import { VoiceRecorder } from '../../apps/web/src/app/admin/voice-recorder';
import { StaffVoice } from '../../apps/web/src/components/staff-voice';
function Fixture() {
  const [file,setFile]=React.useState<File|null>(null);
  return <main><StaffVoice staffId="test-staff" enabled language="en" role="waiter"/><VoiceRecorder disabled={false} onRecorded={setFile}/><output id="recorded">{file?.name || ''}</output></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
