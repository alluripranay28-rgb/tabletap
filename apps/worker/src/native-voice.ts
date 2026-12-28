import type { SupabaseClient } from '@supabase/supabase-js';
import { fallbackMessage } from './voice-message.ts';
import { log } from './log.ts';
export type NativeVoice = {
  staff_id: string; notification_id: string; expires_ms: number; language: string;
  volume: number; clips: string[]; fallback: string;
};
export async function nativeVoiceForDelivery(client: SupabaseClient, id: number): Promise<{ devices: string[]; voice: NativeVoice } | null> {
  try {
    const {data,error}=await client.rpc('native_voice_delivery',{p_delivery_id:id});
    if(error) { log.error('native voice lookup failed',{reason:error.message}); return null; }
    if(!data || !Array.isArray(data.devices) || !['en','te','hi'].includes(data.language) ||
       typeof data.staff_id!=='string' || typeof data.notification_id!=='string' ||
       !Number.isFinite(data.expires_ms) || data.expires_ms<=Date.now() ||
       !Number.isFinite(data.volume) || data.volume<=0) return null;
    const clips: string[]=Array.isArray(data.clips) && data.clips.every((u:unknown)=>typeof u==='string') ? data.clips : [];
    const fallback=fallbackMessage({event_key:data.event_key,title:data.title,payload:{table_number:data.table_label}},data.language);
    if(!clips.length && !fallback) return null;
    return {devices:data.devices,voice:{staff_id:data.staff_id,notification_id:data.notification_id,expires_ms:data.expires_ms,language:data.language,volume:data.volume,clips,fallback}};
  } catch { return null; }
}
