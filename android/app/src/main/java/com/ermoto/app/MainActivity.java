package com.ermoto.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;

public class MainActivity extends BridgeActivity {

    private static final int PERMISSION_REQUEST_CODE = 4417;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestNeededPermissions();
    }

    // Asks for camera, microphone and notification permissions at runtime.
    // Manifest declarations alone do not show the popup on Android 6+.
    private void requestNeededPermissions() {
        ArrayList<String> missing = new ArrayList<>();
        String[] wanted = {
            Manifest.permission.CAMERA,
            Manifest.permission.RECORD_AUDIO,
            Build.VERSION.SDK_INT >= 33 ? Manifest.permission.POST_NOTIFICATIONS : null
        };
        for (String p : wanted) {
            if (p != null && checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                missing.add(p);
            }
        }
        if (!missing.isEmpty()) {
            requestPermissions(missing.toArray(new String[0]), PERMISSION_REQUEST_CODE);
        }
    }
}
