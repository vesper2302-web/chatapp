package local.xingyu.mobile;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.widget.Toast;
import java.io.*;
import java.util.ArrayList;

final class MediaPicker {
    private static final int FILES = 41, CAMERA = 42, SAVE = 43;
    private final Activity owner;
    private final ContentResolver resolver;
    private ValueCallback<Uri[]> upload;
    private Uri cameraOutput;
    private byte[] pendingSave;
    private boolean imagesOnly = true;

    MediaPicker(Activity activity) {
        owner = activity;
        resolver = owner.getContentResolver();
    }

    private void toast(String text) {
        Toast.makeText(owner, text, Toast.LENGTH_SHORT).show();
    }

    void choose(ValueCallback<Uri[]> callback, FileChooserParams params) {
        cancel();
        upload = callback;
        try {
            if (params.isCaptureEnabled()) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, "Xingyu-" + System.currentTimeMillis() + ".jpg");
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
                cameraOutput = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (cameraOutput == null) throw new IllegalStateException();
                Intent shot = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                shot.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutput);
                shot.setClipData(ClipData.newRawUri("photo", cameraOutput));
                shot.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                owner.startActivityForResult(shot, CAMERA);
            } else {
                String[] acceptTypes = params.getAcceptTypes();
                boolean wantsImagesOnly = acceptTypes != null && acceptTypes.length > 0;
                if (wantsImagesOnly) {
                    for (String t : acceptTypes) {
                        if (t == null || t.isEmpty() || "*/*".equals(t) || !t.startsWith("image/")) {
                            wantsImagesOnly = false;
                            break;
                        }
                    }
                }
                imagesOnly = wantsImagesOnly;
                Intent files = new Intent(Intent.ACTION_GET_CONTENT).setType(wantsImagesOnly ? "image/*" : "*/*");
                files.addCategory(Intent.CATEGORY_OPENABLE);
                files.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                owner.startActivityForResult(files, FILES);
            }
        } catch (RuntimeException ex) {
            cancel();
            toast("无法打开相机或相册，请尝试其他选图方式");
        }
    }

    void cancel() {
        if (upload != null) upload.onReceiveValue(null);
        upload = null;
        pendingSave = null;
        if (cameraOutput != null) {
            try { resolver.delete(cameraOutput, null, null); } catch (RuntimeException ignored) {}
            cameraOutput = null;
        }
    }

    private void accept(ArrayList<Uri> list, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return;
        try {
            if (!imagesOnly) {
                list.add(uri);
                return;
            }
            String mime = resolver.getType(uri);
            if (mime != null && mime.matches("image/(jpeg|png|webp|gif)")) list.add(uri);
        } catch (RuntimeException ignored) {}
    }

    void result(int code, int result, Intent data) {
        if (code == SAVE) {
            byte[] bytes = pendingSave;
            pendingSave = null;
            Uri out = data == null ? null : data.getData();
            if (result != Activity.RESULT_OK || bytes == null || out == null || !"content".equals(out.getScheme())) return;
            new Thread(() -> {
                try (OutputStream stream = resolver.openOutputStream(out)) {
                    if (stream == null) throw new IOException();
                    stream.write(bytes);
                    owner.runOnUiThread(() -> toast("图片已保存"));
                } catch (IOException | RuntimeException ex) {
                    owner.runOnUiThread(() -> toast("保存失败"));
                }
            }).start();
            return;
        }
        if ((code != FILES && code != CAMERA) || upload == null) return;
        if (result != Activity.RESULT_OK) { cancel(); return; }
        ArrayList<Uri> items = new ArrayList<>();
        if (code == CAMERA && cameraOutput != null) {
            // Camera output stays private and pending until the next selection or exit.
            items.add(cameraOutput);
        } else if (data != null) {
            ClipData clip = data.getClipData();
            if (clip == null) accept(items, data.getData());
            else for (int i = 0; i < clip.getItemCount(); i++) accept(items, clip.getItemAt(i).getUri());
        }
        if (items.isEmpty()) toast(imagesOnly ? "请选择 JPG、PNG、WebP 或 GIF 图片" : "未能读取所选文件");
        ValueCallback<Uri[]> callback = upload;
        upload = null;
        callback.onReceiveValue(items.isEmpty() ? null : items.toArray(new Uri[0]));
    }

    void save(String value) {
        if (pendingSave != null) return;
        try {
            if (value == null || value.length() > 14 * 1024 * 1024) throw new IllegalArgumentException();
            int comma = value.indexOf(',');
            if (comma < 0 || comma > 40) throw new IllegalArgumentException();
            String prefix = value.substring(0, comma);
            if (!prefix.matches("data:image/(png|jpeg|gif|webp);base64")) throw new IllegalArgumentException();
            String type = prefix.substring(5, prefix.indexOf(';'));
            pendingSave = Base64.decode(value.substring(comma + 1), Base64.DEFAULT);
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(type);
            save.addCategory(Intent.CATEGORY_OPENABLE);
            save.putExtra(Intent.EXTRA_TITLE, "星语-" + System.currentTimeMillis() + "." + type.substring(6));
            owner.startActivityForResult(save, SAVE);
        } catch (RuntimeException ex) {
            pendingSave = null;
            toast("无法保存这张图片");
        }
    }
}
