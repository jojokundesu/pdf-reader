package com.flipvault.pro;

import android.content.ContentResolver;
import android.content.Intent;
import android.os.ParcelFileDescriptor;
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

import java.io.FileInputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;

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
        "application/x-cbz",
        "application/vnd.comicbook-rar",
        "application/x-cbr",
        "application/x-mobipocket-ebook",
        "application/vnd.amazon.ebook",
        "image/vnd.djvu",
        "image/x-djvu",
        "text/plain",
        "text/html"
    };

    /** The most a single range read may return, bounding one call's memory. */
    private static final long MAX_RANGE = 8L * 1024L * 1024L;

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
            // A persisted grant is what lets the reference survive a reboot, so
            // every file says out loud whether it actually got one: the web
            // layer keeps a copy for the ones that did not, rather than storing
            // a URI that is dead after the next restart.
            boolean persisted = persist(uri);
            JSObject file = describe(uri);
            file.put("persisted", persisted);
            files.put(file);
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
                try (android.content.res.AssetFileDescriptor descriptor =
                    resolver.openAssetFileDescriptor(uri, "r")) {
                    if (descriptor != null) {
                        exists = true;
                        size = descriptor.getLength();
                    }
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

    /**
     * Read a window of a linked book straight from the provider.
     *
     * This is what keeps a 524-page PDF out of WebView memory: PDF.js asks for
     * the few kilobytes it needs, and the file descriptor seeks to them. A
     * provider that cannot seek (or reports no size) is rejected with a
     * recognisable code so the web layer falls back to a one-shot read instead
     * of hanging on a range that will never arrive.
     */
    @PluginMethod
    public void readRange(PluginCall call) {
        String raw = call.getString("uri");
        if (raw == null) {
            call.reject("No file given", "RANGE_UNSUPPORTED");
            return;
        }
        com.getcapacitor.JSObject data = call.getData();
        long offset = Math.max(0, data.optLong("offset", 0));
        long length = Math.min(MAX_RANGE, Math.max(0, data.optLong("length", 0)));
        Uri uri = Uri.parse(raw);
        try {
            ContentResolver resolver = getContext().getContentResolver();
            try (ParcelFileDescriptor descriptor = resolver.openFileDescriptor(uri, "r")) {
                if (descriptor == null) {
                    call.reject("That file is not readable", "RANGE_UNSUPPORTED");
                    return;
                }
                try (FileInputStream stream = new FileInputStream(descriptor.getFileDescriptor())) {
                    FileChannel channel = stream.getChannel();
                    long size = channel.size();
                    if (size <= 0) {
                        // Some providers answer with a stream and no length; a
                        // range reader cannot be built on top of that.
                        call.reject("This file has no readable length", "RANGE_UNSUPPORTED");
                        return;
                    }
                    long start = Math.min(offset, size);
                    int take = (int) Math.min(length, size - start);
                    ByteBuffer buffer = ByteBuffer.allocate(take);
                    int read = 0;
                    while (read < take) {
                        int chunk = channel.read(buffer, start + read);
                        if (chunk <= 0) break;
                        read += chunk;
                    }
                    byte[] bytes = new byte[read];
                    buffer.flip();
                    buffer.get(bytes);
                    com.getcapacitor.JSObject out = new com.getcapacitor.JSObject();
                    // android.util.Base64 is available on every supported API
                    // level; java.util.Base64 needs Android 8.
                    out.put(
                        "data",
                        android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
                    );
                    out.put("bytesRead", read);
                    call.resolve(out);
                }
            }
        } catch (java.io.FileNotFoundException missing) {
            // The file is gone: that is a book to relink, not a provider that
            // cannot seek, and the two answers take different paths in the app.
            Log.d(TAG, "readRange missing " + raw + ": " + missing.getMessage());
            call.reject("That file is no longer on this device", "SOURCE_MISSING");
        } catch (SecurityException denied) {
            Log.d(TAG, "readRange denied " + raw + ": " + denied.getMessage());
            call.reject("FlipVault no longer has permission to read this file", "SOURCE_PERMISSION");
        } catch (Exception error) {
            Log.d(TAG, "readRange failed for " + raw + ": " + error.getMessage());
            call.reject("This file cannot be read in ranges", "RANGE_UNSUPPORTED");
        }
    }

    /** Try to make a URI handed over by another app durable. */
    @PluginMethod
    public void persist(PluginCall call) {
        String raw = call.getString("uri");
        JSObject out = new JSObject();
        boolean persisted = raw != null && persist(Uri.parse(raw));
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

    /**
     * Take a durable grant on a URI and report whether the system really holds
     * one. {@code takePersistableUriPermission} throws when the provider never
     * offered a persistable grant — swallowing that exception is what used to
     * make a temporary URI look permanent, which cost the reader their book on
     * the next launch. The persisted-permission list is the only authority.
     */
    private boolean persist(Uri uri) {
        if (uri == null) return false;
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception error) {
            // Providers throw SecurityException for a refused grant and
            // IllegalArgumentException or UnsupportedOperationException for a
            // URI they never offered one on; all of them mean "not durable".
            Log.d(TAG, "Could not persist " + uri + ": " + error.getMessage());
            return false;
        }
        return holdsPersistedGrant(uri);
    }

    private boolean holdsPersistedGrant(Uri uri) {
        try {
            for (android.content.UriPermission permission : getContext()
                .getContentResolver()
                .getPersistedUriPermissions()) {
                if (permission.isReadPermission() && permission.getUri().equals(uri)) return true;
            }
        } catch (Exception error) {
            Log.d(TAG, "getPersistedUriPermissions failed: " + error.getMessage());
        }
        // No confirmed grant means no durable reference.
        return false;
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
