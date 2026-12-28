package com.tabletap.business;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TableTapVoice")
public class TableTapVoicePlugin extends Plugin {
    @PluginMethod public void bindStaff(PluginCall call) {
        String staff = call.getString("staffId");
        if (staff == null || !staff.matches("(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")) {
            call.reject("Invalid staff identity"); return;
        }
        if (VoiceState.bind(getContext(),staff)) call.resolve(); else call.reject("Could not save device binding");
    }
    @PluginMethod public void clearStaff(PluginCall call) {
        if (!VoiceState.clear(getContext())) { call.reject("Could not clear device binding"); return; }
        getContext().stopService(new Intent(getContext(),VoicePlaybackService.class));
        call.resolve();
    }
    @PluginMethod public void hasPlayed(PluginCall call) {
        JSObject result = new JSObject();
        result.put("played",VoiceState.played(getContext(),call.getString("staffId"),call.getString("notificationId")));
        call.resolve(result);
    }
}
