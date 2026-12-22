package local.xingyu.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Native 16kHz 16-bit mono PCM WAV voice recorder for Android, mirroring iOS AVAudioRecorder bridge.
 * Emits JSON events to window.__xingyuNativeVoiceEvent(...).
 */
final class NativeVoiceRecorder {
    static final int REQ_RECORD_AUDIO = 44;
    private static final int SAMPLE_RATE = 16000;
    private static final int MAX_PCM_BYTES = SAMPLE_RATE * 2 * 95; // ~95s cap (~3.04 MB)

    interface Listener {
        void onVoiceEvent(String jsonPayload);
    }

    private final Activity activity;
    private final Listener listener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean recording = new AtomicBoolean(false);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private AudioRecord audioRecord;
    private Thread recordThread;
    private ByteArrayOutputStream pcmBuffer;
    private boolean pendingStartAfterPermission;

    NativeVoiceRecorder(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    void handleAction(String action) {
        if ("cancel".equals(action)) {
            cancel(true);
            return;
        }
        if ("stop".equals(action)) {
            stopAndDeliver();
            return;
        }
        if ("start".equals(action)) {
            if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                pendingStartAfterPermission = true;
                activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO);
                return;
            }
            beginRecording();
        }
    }

    void onPermissionResult(int requestCode, int[] grantResults) {
        if (requestCode != REQ_RECORD_AUDIO) return;
        boolean shouldStart = pendingStartAfterPermission;
        pendingStartAfterPermission = false;
        if (!shouldStart) return;
        if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            beginRecording();
        } else {
            emitError("请在系统设置 → 应用权限 → 麦克风 中允许「星语」使用麦克风");
        }
    }

    private synchronized void beginRecording() {
        cancel(false);
        int minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        if (minBuf <= 0) {
            emitError("当前设备不支持 16kHz 麦克风录音");
            return;
        }
        int bufSize = Math.max(minBuf * 2, 4096);
        AudioRecord rec = null;
        try {
            rec = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize
            );
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                rec = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufSize
                );
            }
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                emitError("无法初始化麦克风录音");
                return;
            }
            rec.startRecording();
        } catch (SecurityException sec) {
            if (rec != null) {
                try { rec.release(); } catch (RuntimeException ignored) {}
            }
            emitError("未获得麦克风录音权限");
            return;
        } catch (RuntimeException ex) {
            if (rec != null) {
                try { rec.release(); } catch (RuntimeException ignored) {}
            }
            emitError("录音启动失败：" + ex.getMessage());
            return;
        }

        final AudioRecord activeRec = rec;
        final ByteArrayOutputStream out = new ByteArrayOutputStream(SAMPLE_RATE * 2 * 4);
        audioRecord = activeRec;
        pcmBuffer = out;
        cancelled.set(false);
        recording.set(true);

        recordThread = new Thread(() -> {
            byte[] chunk = new byte[bufSize];
            while (recording.get()) {
                int read = activeRec.read(chunk, 0, chunk.length);
                if (read > 0) {
                    synchronized (out) {
                        if (out.size() + read <= MAX_PCM_BYTES) {
                            out.write(chunk, 0, read);
                        } else {
                            recording.set(false);
                            break;
                        }
                    }
                } else if (read < 0) {
                    break;
                }
            }
        }, "xingyu-voice-rec");
        recordThread.start();
        emitSimple("started");
    }

    private synchronized void stopAndDeliver() {
        if (!recording.get() || audioRecord == null || pcmBuffer == null) {
            emitError("not_recording");
            return;
        }
        recording.set(false);
        final AudioRecord rec = audioRecord;
        final Thread th = recordThread;
        final ByteArrayOutputStream out = pcmBuffer;
        audioRecord = null;
        recordThread = null;
        pcmBuffer = null;

        new Thread(() -> {
            try {
                rec.stop();
            } catch (RuntimeException ignored) {}
            if (th != null) {
                try { th.join(800); } catch (InterruptedException ignored) {}
            }
            try {
                rec.release();
            } catch (RuntimeException ignored) {}
            if (cancelled.get()) return;
            byte[] pcm;
            synchronized (out) {
                pcm = out.toByteArray();
            }
            if (pcm.length == 0) {
                emitError("未录制到有效语音");
                return;
            }
            byte[] wav = wrapWav16kMono(pcm);
            String base64 = Base64.encodeToString(wav, Base64.NO_WRAP);
            try {
                JSONObject obj = new JSONObject();
                obj.put("type", "result");
                obj.put("ok", true);
                obj.put("mimeType", "audio/wav");
                obj.put("audioBase64", base64);
                emitJson(obj.toString());
            } catch (Exception ex) {
                emitError("音频编码失败");
            }
        }, "xingyu-voice-flush").start();
    }

    synchronized void cancel(boolean notifyWeb) {
        cancelled.set(true);
        recording.set(false);
        AudioRecord rec = audioRecord;
        Thread th = recordThread;
        audioRecord = null;
        recordThread = null;
        pcmBuffer = null;
        if (rec != null) {
            try { rec.stop(); } catch (RuntimeException ignored) {}
            try { rec.release(); } catch (RuntimeException ignored) {}
        }
        if (th != null) {
            try { th.join(250); } catch (InterruptedException ignored) {}
        }
        if (notifyWeb) {
            emitSimple("cancelled");
        }
    }

    private static byte[] wrapWav16kMono(byte[] pcm) {
        int dataLen = pcm.length;
        int totalLen = 36 + dataLen;
        int byteRate = SAMPLE_RATE * 2;
        byte[] wav = new byte[44 + dataLen];
        wav[0] = 'R'; wav[1] = 'I'; wav[2] = 'F'; wav[3] = 'F';
        writeIntLE(wav, 4, totalLen);
        wav[8] = 'W'; wav[9] = 'A'; wav[10] = 'V'; wav[11] = 'E';
        wav[12] = 'f'; wav[13] = 'm'; wav[14] = 't'; wav[15] = ' ';
        writeIntLE(wav, 16, 16);
        writeShortLE(wav, 20, 1); // PCM
        writeShortLE(wav, 22, 1); // Mono
        writeIntLE(wav, 24, SAMPLE_RATE);
        writeIntLE(wav, 28, byteRate);
        writeShortLE(wav, 32, 2); // Block align
        writeShortLE(wav, 34, 16); // Bits per sample
        wav[36] = 'd'; wav[37] = 'a'; wav[38] = 't'; wav[39] = 'a';
        writeIntLE(wav, 40, dataLen);
        System.arraycopy(pcm, 0, wav, 44, dataLen);
        return wav;
    }

    private static void writeIntLE(byte[] buf, int off, int val) {
        buf[off] = (byte) (val & 0xff);
        buf[off + 1] = (byte) ((val >> 8) & 0xff);
        buf[off + 2] = (byte) ((val >> 16) & 0xff);
        buf[off + 3] = (byte) ((val >> 24) & 0xff);
    }

    private static void writeShortLE(byte[] buf, int off, int val) {
        buf[off] = (byte) (val & 0xff);
        buf[off + 1] = (byte) ((val >> 8) & 0xff);
    }

    private void emitSimple(String type) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", type);
            emitJson(obj.toString());
        } catch (Exception ignored) {}
    }

    private void emitError(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", "error");
            obj.put("message", message == null ? "录音失败" : message);
            emitJson(obj.toString());
        } catch (Exception ignored) {}
    }

    private void emitJson(final String json) {
        mainHandler.post(() -> listener.onVoiceEvent(json));
    }
}
