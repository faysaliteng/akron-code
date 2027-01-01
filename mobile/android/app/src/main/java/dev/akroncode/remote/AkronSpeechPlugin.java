package dev.akroncode.remote;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * Speaking a message (src/speech-ui.mjs): the phone's own speech recognition turns the words into text, on the phone itself
 * where it can. The app keeps no sound; the page gets the text only. The same methods and events as ios/App/App/Speech.swift.
 */
@CapacitorPlugin(name = "AkronSpeech", permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) })
public class AkronSpeechPlugin extends Plugin {

    private SpeechRecognizer recognizer;
    private int turn = 0;

    private JSObject state() {
        JSObject o = new JSObject();
        o.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()) || onDevice());
        PermissionState p = getPermissionState("microphone");
        o.put("permission", p == PermissionState.GRANTED ? "granted" : p == PermissionState.DENIED ? "denied" : "prompt");
        return o;
    }

    private boolean onDevice() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(state());
    }

    @PluginMethod
    public void ask(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) call.resolve(state());
        else requestPermissionForAlias("microphone", call, "asked");
    }

    @PermissionCallback
    private void asked(PluginCall call) {
        call.resolve(state());
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("The settings could not be opened.");
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Akron Remote may not use the microphone. Allow it in the phone’s settings, or type.");
            return;
        }
        String lang = call.getString("lang", "");
        getActivity().runOnUiThread(() -> {
            close();
            turn += 1;
            try {
                listen(turn, lang, onDevice());
                JSObject o = new JSObject();
                o.put("turn", turn);
                call.resolve(o);
            } catch (Exception e) {
                close();
                call.reject("Speech recognition did not start. Type your message.");
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recognizer != null) recognizer.stopListening(); // the last words still come, then "end"
            call.resolve();
        });
    }

    private void listen(int mine, String lang, boolean here) {
        Context c = getContext();
        recognizer = here && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? SpeechRecognizer.createOnDeviceSpeechRecognizer(c) : SpeechRecognizer.createSpeechRecognizer(c);
        recognizer.setRecognitionListener(new Heard(mine, lang, here));
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, c.getPackageName());
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 3000L);
        if (!lang.isEmpty()) i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        recognizer.startListening(i);
    }

    private void close() {
        if (recognizer == null) return;
        SpeechRecognizer r = recognizer;
        recognizer = null;
        try {
            r.destroy();
        } catch (Exception ignored) {
            // its service has gone already
        }
    }

    private void end(int mine, String text, String error) {
        if (mine != turn || recognizer == null) return;
        close();
        JSObject o = new JSObject();
        o.put("turn", mine);
        if (text != null && !text.isEmpty()) o.put("text", text);
        if (error != null) o.put("error", error);
        notifyListeners("end", o);
    }

    @Override
    protected void handleOnDestroy() {
        close();
    }

    private static String best(Bundle b) {
        ArrayList<String> all = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return all == null || all.isEmpty() || all.get(0) == null ? "" : all.get(0);
    }

    private class Heard implements RecognitionListener {

        private final int mine;
        private final String lang;
        private final boolean here;
        private String last = "";

        Heard(int mine, String lang, boolean here) {
            this.mine = mine;
            this.lang = lang;
            this.here = here;
        }

        @Override
        public void onPartialResults(Bundle b) {
            String text = best(b);
            if (mine != turn || recognizer == null || text.isEmpty()) return;
            last = text;
            JSObject o = new JSObject();
            o.put("turn", mine);
            o.put("text", text);
            o.put("done", false);
            notifyListeners("partial", o);
        }

        @Override
        public void onResults(Bundle b) {
            end(mine, best(b), null);
        }

        @Override
        public void onError(int code) {
            if (mine != turn || recognizer == null) return;
            // 12 and 13 (Android 13): the recogniser on the phone does not know the language, or has not fetched it. The phone's usual one may.
            if (here && last.isEmpty() && (code == 12 || code == 13) && SpeechRecognizer.isRecognitionAvailable(getContext())) {
                close();
                try {
                    listen(mine, lang, false);
                    return;
                } catch (Exception e) {
                    close();
                }
            }
            if (recognizer == null) {
                JSObject o = new JSObject();
                o.put("turn", mine);
                o.put("error", "Speech recognition did not start. Type your message.");
                notifyListeners("end", o);
                return;
            }
            end(mine, "", last.isEmpty() ? why(code) : null);
        }

        private String why(int code) {
            switch (code) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                    return null; // the page says that nothing was heard
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                case SpeechRecognizer.ERROR_SERVER:
                    return "The phone’s speech recognition needs the internet and did not reach it. Type your message.";
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                    return "The phone’s speech recognition may not use the microphone. Allow it in the phone’s settings, or type.";
                case SpeechRecognizer.ERROR_AUDIO:
                    return "The microphone could not be used. Another app may be using it.";
                case 12:
                case 13:
                    return "The phone’s speech recognition does not know this language yet. Add it in the phone’s settings, or type.";
                default:
                    return "Speech recognition stopped. Tap the microphone to try again, or type.";
            }
        }

        @Override
        public void onReadyForSpeech(Bundle b) {}

        @Override
        public void onBeginningOfSpeech() {}

        @Override
        public void onRmsChanged(float db) {}

        @Override
        public void onBufferReceived(byte[] sound) {}

        @Override
        public void onEndOfSpeech() {}

        @Override
        public void onEvent(int type, Bundle b) {}
    }
}
