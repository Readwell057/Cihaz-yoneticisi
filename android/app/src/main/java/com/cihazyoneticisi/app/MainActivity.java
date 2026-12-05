package com.cihazyoneticisi.app;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Yerel eklenti, super.onCreate'ten önce kaydedilmelidir
        registerPlugin(FileManagerPlugin.class);
        registerPlugin(AppManagerPlugin.class);
        super.onCreate(savedInstanceState);

        // Geri tuşu: önce arayüzdeki açık paneli/seçim modunu kapat
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "window.__handleBack ? window.__handleBack() : false",
                    handled -> {
                        if (!"true".equals(handled)) moveTaskToBack(true);
                    });
            }
        });
    }
}
