'use client';
import { useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';

type Handle = { remove(): Promise<void> };
type PushEvents = { registration: {value?: unknown}; pushNotificationActionPerformed: {notification?: {data?: {url?: unknown}}} }; type Push = {
  checkPermissions(): Promise<{receive:string}>;
  requestPermissions(): Promise<{receive:string}>;
  createChannel(options: object): Promise<void>;
  register(): Promise<void>;
  unregister(): Promise<void>;
  addListener<E extends keyof PushEvents>(event:E, callback:(value:PushEvents[E])=>void): Promise<Handle>;
};
export function nativePush(): Push | undefined {
  const cap = (window as unknown as {Capacitor?: {getPlatform?:()=>string; Plugins?: {PushNotifications?:Push}}}).Capacitor;
  return cap?.getPlatform?.() === 'android' ? cap.Plugins?.PushNotifications : undefined;
}
type VoicePlugin = {
  bindStaff(options:{staffId:string}):Promise<void>;
  clearStaff():Promise<void>;
  hasPlayed(options:{staffId:string;notificationId:string}):Promise<{played:boolean}>;
};
export function nativeVoice(): VoicePlugin | undefined {
  const cap=(window as unknown as {Capacitor?: {getPlatform?:()=>string; Plugins?: {TableTapVoice?:VoicePlugin}}}).Capacitor;
  return cap?.getPlatform?.()==='android' ? cap.Plugins?.TableTapVoice : undefined;
}
export const TOKEN_KEY = 'tabletap-native-push-token';
export function NativePush({staffId}:{staffId:string}) {
  useEffect(() => {
    const push = nativePush();
    if (!push) return;
    const db = createClient();
    let stopped = false;
    const handles: Handle[] = [];
    async function start() {
      const p = push!;
      const h = await p.addListener('registration', async ({value}) => {
        if (stopped || typeof value !== 'string') return;
        const previous = localStorage.getItem(TOKEN_KEY);
        let label='TableTap Business';
        const voice=nativeVoice();
        if(voice) {
          try { await voice.bindStaff({staffId}); label='TableTap Business Voice v1'; } catch {}
        }
        if(stopped) return;
        const {error} = await db.rpc('save_push_subscription', {p_endpoint:value,p_p256dh:null,p_auth:null,p_platform:'android',p_device_label:label});
        if (error || stopped) return;
        localStorage.setItem(TOKEN_KEY,value);
        if (previous && previous !== value) await db.rpc('remove_push_subscription',{p_endpoint:previous});
      });
      if (stopped) { await h.remove(); return; }
      handles.push(h);
      const action = await p.addListener('pushNotificationActionPerformed', ({notification}) => {
        const path = notification?.data?.url;
        if (typeof path !== 'string') return;
        const url = new URL(path,location.origin);
        if (url.origin === location.origin) location.assign(url.href);
      });
      if (stopped) { await action.remove(); return; }
      handles.push(action);
      await p.createChannel({id:'tabletap_staff',name:'Staff alerts',importance:5,vibration:true,visibility:1});
      let permission = await p.checkPermissions();
      if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') permission = await p.requestPermissions();
      if (!stopped && permission.receive === 'granted') await p.register();
    }
    void start().catch(()=>console.warn('Native notification setup failed'));
    return () => { stopped = true; for (const h of handles) void h.remove(); };
  },[staffId]);
  return null;
}
