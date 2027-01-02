package dev.akroncode.remote;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AkronSpeechPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
