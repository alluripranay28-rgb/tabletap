package com.tabletap.business;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TableTapVoicePlugin.class);
        registerPlugin(TableTapPrinterPlugin.class);
        super.onCreate(savedInstanceState);
    }
    @Override public void onResume() {
        super.onResume();
        VoiceState.foreground = true;
    }
    @Override public void onPause() {
        VoiceState.foreground = false;
        super.onPause();
    }
}
