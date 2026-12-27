package com.tabletap.business;

import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioManager;
import android.os.Build;
import android.os.PowerManager;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Iterator;

final class VoiceState {
    static volatile boolean foreground = false;
    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("tabletap_native_voice_v1", Context.MODE_PRIVATE);
    }
    static synchronized boolean bind(Context c, String staff) {
        SharedPreferences p = prefs(c);
        if (staff.equals(p.getString("staff", ""))) return true;
        return p.edit().clear().putString("staff", staff).commit();
    }
    static synchronized boolean clear(Context c) { return prefs(c).edit().clear().commit(); }
    static boolean matches(Context c, String staff) {
        return staff != null && !staff.isEmpty() && staff.equals(prefs(c).getString("staff", ""));
    }
    static synchronized boolean played(Context c, String staff, String id) {
        if (!matches(c, staff) || id == null) return false;
        try { long age = System.currentTimeMillis() - new JSONObject(prefs(c).getString("seen","{}")).optLong(id,0);
            return age >= 0 && age < 180000L;
        } catch (Exception ignored) { return false; }
    }
    static synchronized boolean reserve(Context c, String staff, String id) {
        if (!matches(c, staff) || id == null || played(c,staff,id)) return false;
        try {
            long now = System.currentTimeMillis();
            JSONObject seen = new JSONObject(prefs(c).getString("seen","{}"));
            ArrayList<String> remove = new ArrayList<>();
            Iterator<String> keys = seen.keys();
            while (keys.hasNext()) { String key=keys.next(); if (now-seen.optLong(key,0)>180000L) remove.add(key); }
            for (String key:remove) seen.remove(key);
            if (seen.length() >= 200) return false;
            seen.put(id,now);
            return prefs(c).edit().putString("seen",seen.toString()).commit();
        } catch (Exception ignored) { return false; }
    }
    static boolean background(Context c) {
        PowerManager power = (PowerManager)c.getSystemService(Context.POWER_SERVICE);
        KeyguardManager lock = (KeyguardManager)c.getSystemService(Context.KEYGUARD_SERVICE);
        return !foreground || !power.isInteractive() || lock.isKeyguardLocked();
    }
    static boolean audible(Context c) {
        AudioManager audio = (AudioManager)c.getSystemService(Context.AUDIO_SERVICE);
        NotificationManager manager = (NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (!androidx.core.app.NotificationManagerCompat.from(c).areNotificationsEnabled() || audio.getRingerMode()!=AudioManager.RINGER_MODE_NORMAL
                || audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION)==0) return false;
        if (Build.VERSION.SDK_INT>=23 && manager.getCurrentInterruptionFilter()!=NotificationManager.INTERRUPTION_FILTER_ALL) return false;
        if (Build.VERSION.SDK_INT>=26 && manager.getNotificationChannel("tabletap_staff")!=null
                && manager.getNotificationChannel("tabletap_staff").getImportance()<NotificationManager.IMPORTANCE_DEFAULT) return false;
        return true;
    }
    private VoiceState() {}
}
