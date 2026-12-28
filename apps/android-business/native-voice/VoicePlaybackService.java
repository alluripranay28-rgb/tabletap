package com.tabletap.business;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.core.app.NotificationCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class VoicePlaybackService extends Service {
    private static final String CHANNEL = "tabletap_voice_playback";
    private static final int NOTIFICATION = 77141;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicInteger pending = new AtomicInteger();
    private volatile boolean stopped;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private static final AudioAttributes ATTRS = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();

    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        if(Build.VERSION.SDK_INT>=26) {
            NotificationChannel channel=new NotificationChannel(CHANNEL,"Voice playback",NotificationManager.IMPORTANCE_LOW);
            channel.setSound(null,null); nm.createNotificationChannel(channel);
        }
        Notification note=new NotificationCompat.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("TableTap voice alert").setSilent(true).setOngoing(true).build();
        if(Build.VERSION.SDK_INT>=29) startForeground(NOTIFICATION,note,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTIFICATION,note);
        if (intent==null || pending.incrementAndGet()>12) {
            if(intent!=null) pending.decrementAndGet();
            if(pending.get()==0) stopSelf(startId);
            return START_NOT_STICKY;
        }
        String raw=intent.getStringExtra("voice");
        executor.execute(()->{
            try { if(raw!=null) announce(new JSONObject(raw)); }
            catch(Exception ignored) { /* conventional notification remains */ }
            finally { if(pending.decrementAndGet()==0) main.post(()->{ if(pending.get()==0) stopSelf(); }); }
        });
        return START_NOT_STICKY;
    }

    private boolean eligible(JSONObject v,AtomicBoolean focus) {
        return !stopped && focus.get() && VoiceState.matches(this,v.optString("staff_id"))
            && v.optLong("expires_ms",0)>System.currentTimeMillis() && VoiceState.audible(this);
    }
    private void announce(JSONObject v) throws Exception {
        AtomicBoolean focus=new AtomicBoolean(true);
        if(!eligible(v,focus) || !VoiceState.background(this)) return;
        float volume=(float)v.optDouble("volume",0);
        if(volume<=0 || volume>1) return;
        AudioManager am=(AudioManager)getSystemService(AUDIO_SERVICE);
        AudioManager.OnAudioFocusChangeListener listener=change->{ if(change<0) focus.set(false); };
        AudioFocusRequest request=null;
        int granted;
        if(Build.VERSION.SDK_INT>=26) {
            request=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(ATTRS).setOnAudioFocusChangeListener(listener).build();
            granted=am.requestAudioFocus(request);
        } else { granted=am.requestAudioFocus(listener,AudioManager.STREAM_NOTIFICATION,AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK); }
        if(granted!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return;
        PowerManager.WakeLock wake=((PowerManager)getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"TableTap:voice");
        try {
            wake.acquire(45000L);
            if(!VoiceState.reserve(this,v.optString("staff_id"),v.optString("notification_id"))) return;
            long deadline=android.os.SystemClock.elapsedRealtime()+35000L;
            JSONArray clips=v.optJSONArray("clips");
            boolean complete=clips!=null && clips.length()>0 && clips.length()<=4;
            if(complete) for(int i=0;i<clips.length();i++) {
                if(!eligible(v,focus) || !clip(clips.optString(i),volume,v,focus,deadline)) { complete=false; break; }
            }
            if(!complete && eligible(v,focus)) speak(v,volume,focus,deadline);
        } finally {
            if(wake.isHeld()) wake.release();
            if(Build.VERSION.SDK_INT>=26 && request!=null) am.abandonAudioFocusRequest(request); else am.abandonAudioFocus(listener);
        }
    }
    private boolean waitFor(CountDownLatch latch,JSONObject v,AtomicBoolean focus,long deadline) throws InterruptedException {
        while(eligible(v,focus) && android.os.SystemClock.elapsedRealtime()<deadline) {
            if(latch.await(200,TimeUnit.MILLISECONDS)) return eligible(v,focus);
        }
        return false;
    }
    private boolean clip(String url,float volume,JSONObject v,AtomicBoolean focus,long deadline) {
        Uri u=Uri.parse(url);
        if(!"https".equals(u.getScheme()) || !"jpqdsybyovomkaisrlmp.supabase.co".equals(u.getHost())
            || u.getPath()==null || !u.getPath().startsWith("/storage/v1/object/public/voice-clips/")) return false;
        MediaPlayer player=new MediaPlayer();
        try {
            CountDownLatch prepared=new CountDownLatch(1), done=new CountDownLatch(1);
            AtomicBoolean error=new AtomicBoolean(false);
            player.setAudioAttributes(ATTRS); player.setVolume(volume,volume);
            player.setOnPreparedListener(p->prepared.countDown());
            player.setOnCompletionListener(p->done.countDown());
            player.setOnErrorListener((p,w,e)->{error.set(true);prepared.countDown();done.countDown();return true;});
            player.setDataSource(url); player.prepareAsync();
            if(!waitFor(prepared,v,focus,Math.min(deadline,android.os.SystemClock.elapsedRealtime()+8000L)) || error.get()) return false;
            player.start();
            return waitFor(done,v,focus,Math.min(deadline,android.os.SystemClock.elapsedRealtime()+12000L)) && !error.get();
        } catch(Exception ex) { return false; }
        finally { try { player.release(); } catch(Exception ignored) {} }
    }
    private void speak(JSONObject v,float volume,AtomicBoolean focus,long deadline) throws InterruptedException {
        String language=v.optString("language"), text=v.optString("fallback");
        if(text.isEmpty() || !(language.equals("en")||language.equals("hi")||language.equals("te"))) return;
        CountDownLatch init=new CountDownLatch(1),done=new CountDownLatch(1);
        AtomicInteger status=new AtomicInteger(TextToSpeech.ERROR);
        TextToSpeech tts=new TextToSpeech(this,s->{status.set(s);init.countDown();});
        try {
            if(!waitFor(init,v,focus,Math.min(deadline,android.os.SystemClock.elapsedRealtime()+5000L)) || status.get()!=TextToSpeech.SUCCESS) return;
            if(tts.setLanguage(Locale.forLanguageTag(language+"-IN"))<0) return;
            tts.setAudioAttributes(ATTRS);
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener(){
                @Override public void onStart(String id){}
                @Override public void onDone(String id){done.countDown();}
                @Override public void onError(String id){done.countDown();}
            });
            android.os.Bundle params=new android.os.Bundle(); params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME,volume);
            if(tts.speak(text,TextToSpeech.QUEUE_FLUSH,params,v.optString("notification_id"))==TextToSpeech.SUCCESS)
                waitFor(done,v,focus,deadline);
        } finally { tts.stop(); tts.shutdown(); }
    }
    @Override public void onDestroy() {
        stopped=true; executor.shutdownNow();
        if(Build.VERSION.SDK_INT>=24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        super.onDestroy();
    }
}
