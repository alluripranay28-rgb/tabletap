package com.tabletap.business;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import org.json.JSONObject;
import java.util.Map;

public class VoiceMessagingService extends MessagingService {
    static final String CHANNEL = "tabletap_staff";
    @Override public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String,String> d = message.getData();
        if (!"1".equals(d.get("tabletap_voice"))) { super.onMessageReceived(message); return; }
        try {
            JSONObject voice = new JSONObject(d.get("voice"));
            String staff = voice.optString("staff_id");
            String id = voice.optString("notification_id");
            if (!VoiceState.matches(this,staff) || id.isEmpty()) return;
            NotificationManager manager = (NotificationManager)getSystemService(NOTIFICATION_SERVICE);
            if (!androidx.core.app.NotificationManagerCompat.from(this).areNotificationsEnabled()) return;
            if (Build.VERSION.SDK_INT>=26 && manager.getNotificationChannel(CHANNEL)==null) {
                NotificationChannel channel = new NotificationChannel(CHANNEL,"Staff alerts",NotificationManager.IMPORTANCE_HIGH);
                channel.enableVibration(true); channel.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
                manager.createNotificationChannel(channel);
            }
            Intent open = new Intent(this,MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .setData(Uri.parse("tabletap://notification/"+id))
                .putExtra("google.message_id",id)
                .putExtra("url",safePath(d.get("url")));
            PendingIntent tap = PendingIntent.getActivity(this,id.hashCode(),open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
            String title = d.get("title")==null?"TableTap":d.get("title");
            String body = d.get("body")==null?"":d.get("body");
            NotificationCompat.Builder n = new NotificationCompat.Builder(this,CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title).setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body)).setContentIntent(tap)
                .setPriority(NotificationCompat.PRIORITY_HIGH).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true).setOnlyAlertOnce(true).setDefaults(NotificationCompat.DEFAULT_SOUND|NotificationCompat.DEFAULT_VIBRATE);
            manager.notify("tabletap:"+id,1,n.build());
            if (voice.optLong("expires_ms",0)<System.currentTimeMillis() || message.getPriority()!=RemoteMessage.PRIORITY_HIGH || !VoiceState.background(this)
                    || !VoiceState.audible(this) || VoiceState.played(this,staff,id)) return;
            // FCM grants a short background start exemption for time-sensitive user-visible notifications.
            Intent play = new Intent(this,VoicePlaybackService.class).putExtra("voice",voice.toString());
            try { ContextCompat.startForegroundService(this,play); }
            catch (RuntimeException ignored) { /* visible conventional alert remains */ }
        } catch (Exception ignored) { /* malformed voice payload is not trusted */ }
    }
    private String safePath(String route) {
        return route!=null && route.startsWith("/") && !route.startsWith("//") && !route.contains("\\") ? route : "/";
    }
}
