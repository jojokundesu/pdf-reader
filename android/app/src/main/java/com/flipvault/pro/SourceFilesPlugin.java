package com.flipvault.pro;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Log;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Lets the web layer keep a book where the reader saved it instead of copying
 * it into the app's private storage.
 *
 * The Storage Access Framework hands out a {@code content://} URI together with
 * a grant that can be made persistable, so FlipVault can remember the file
 * across restarts and read it on demand through the WebView's local server.
 * Nothing leaves the device and no second copy is ever written.
 */
@CapacitorPlugin(name = "SourceFiles")
public class SourceFilesPlugin extends Plugin {

    private static final String TAG = "SourceFiles";
    private static final String[] BOOK_MIME_TYPES = new String[] {
        "application/pdf",
        "application/epub+zip",
        "application/vnd.comicbook+zip",
        "application/x-mobipocket-ebook",
        "image/vnd.djvu",
        "text/plain"
    };

    @PluginMethod
    public void pick(PluginCall call) {
        boolean multiple = Boolean.TRUE.equals(call.getBoolean("multiple", false));
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, BOOK_MIME_TYPES);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject response = new JSObject();
        JSArray files = new JSArray();
        Intent data = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || data == null) {
            // A cancelled picker is not an error: the reader simply changed
            // their mind, and the web layer must not fall back to a second
            // dialog behind their back.
            response.put("files", files);
            call.resolve(response);
            return;
        }
        java.util.List<Uri> uris = new java.util.ArrayList<>();
        if (data.getClipData() != null) {
            for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                uris.add(data.getClipData().getItemAt(i).getUri());
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        for (Uri uri : uris) {
            // A persisted grant is what lets the reference survive a reboot.
            persist(uri);
            files.put(describe(uri));
        }
        response.put("files", files);
        call.resolve(response);
    }

    /** Does this reference still resolve, and how big is the file? */
    @PluginMethod
    public void stat(PluginCall call) {
        JSObject out = new JSObject();
        String raw = call.getString("uri");
        Uri uri = raw == null ? null : Uri.parse(raw);
        boolean exists = false;
        long size = 0;
        String name = "";
        if (uri != null) {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                android.content.res.AssetFileDescriptor descriptor =
                    resolver.openAssetFileDescriptor(uri, "r");
                if (descriptor != null) {
                    exists = true;
                    size = descriptor.getLength();
                    descriptor.close();
                }
                try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex);
                        if (size <= 0 && sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
                    }
                }
            } catch (Exception error) {
                Log.d(TAG, "stat failed for " + raw + ": " + error.getMessage());
                exists = false;
            }
        }
        out.put("exists", exists);
        out.put("size", size);
        out.put("name", name);
        call.resolve(out);
    }

    /** Try to make a URI handed over by another app durable. */
    @PluginMethod
    public void persist(PluginCall call) {
        String raw = call.getString("uri");
        JSObject out = new JSObject();
        boolean persisted = false;
        if (raw != null) {
            try {
                persist(Uri.parse(raw));
                persisted = true;
            } catch (Exception error) {
                Log.d(TAG, "persist failed: " + error.getMessage());
            }
        }
        out.put("persisted", persisted);
        call.resolve(out);
    }

    /** Give the grant back when a book leaves the library. */
    @PluginMethod
    public void release(PluginCall call) {
        String raw = call.getString("uri");
        if (raw != null) {
            try {
                getContext()
                    .getContentResolver()
                    .releasePersistableUriPermission(
                        Uri.parse(raw),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    );
            } catch (Exception error) {
                Log.d(TAG, "release failed: " + error.getMessage());
            }
        }
        call.resolve();
    }

    private void persist(Uri uri) {
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException error) {
            Log.d(TAG, "Could not persist " + uri + ": " + error.getMessage());
        }
    }

    private JSObject describe(Uri uri) {
        JSObject file = new JSObject();
        file.put("uri", uri.toString());
        String name = "";
        long size = 0;
        try (Cursor cursor = getContext()
            .getContentResolver()
            .query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex);
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
            }
        } catch (Exception error) {
            Log.d(TAG, "describe failed: " + error.getMessage());
        }
        file.put("name", name);
        file.put("size", size);
        return file;
    }
}
