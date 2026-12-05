package com.flipvault.pro;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Reading a book in place needs the Storage Access Framework, so the
        // plugin has to exist before the bridge starts serving the web layer.
        registerPlugin(SourceFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
