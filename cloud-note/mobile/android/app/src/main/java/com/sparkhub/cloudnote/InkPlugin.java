package com.sparkhub.cloudnote;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.vision.digitalink.DigitalInkRecognition;
import com.google.mlkit.vision.digitalink.DigitalInkRecognitionModel;
import com.google.mlkit.vision.digitalink.DigitalInkRecognitionModelIdentifier;
import com.google.mlkit.vision.digitalink.DigitalInkRecognizer;
import com.google.mlkit.vision.digitalink.DigitalInkRecognizerOptions;
import com.google.mlkit.vision.digitalink.Ink;
import com.google.mlkit.vision.digitalink.RecognitionResult;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;

/**
 * 손글씨를 글자로 읽는다 (ML Kit 디지털 잉크 인식). 인식은 기기 안에서 하고 필기를 밖으로 보내지 않는다.
 * 언어별 인식 자료(약 20MB)는 처음 쓸 때 한 번 내려받는다.
 */
@CapacitorPlugin(name = "InkText")
public class InkPlugin extends Plugin {
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private DigitalInkRecognizer recognizer;
    private String recognizerLang;

    private DigitalInkRecognitionModel model(String lang) throws Exception {
        DigitalInkRecognitionModelIdentifier id = DigitalInkRecognitionModelIdentifier.fromLanguageTag(lang);
        if (id == null) throw new Exception("이 언어는 손글씨 인식을 지원하지 않습니다: " + lang);
        return DigitalInkRecognitionModel.builder(id).build();
    }

    @PluginMethod
    public void ready(final PluginCall call) {
        pool.execute(() -> {
            try {
                boolean ok = Tasks.await(RemoteModelManager.getInstance().isModelDownloaded(model(call.getString("lang", "ko"))), 20, TimeUnit.SECONDS);
                call.resolve(new JSObject().put("ready", ok));
            } catch (Exception e) {
                call.resolve(new JSObject().put("ready", false));
            }
        });
    }

    /** { lang, lines: [[ [x,y,x,y,…], … ], …] } -> { texts: [줄마다 읽은 글자] } */
    @PluginMethod
    public void recognize(final PluginCall call) {
        pool.execute(() -> {
            try {
                String lang = call.getString("lang", "ko");
                DigitalInkRecognitionModel m = model(lang);
                RemoteModelManager mgr = RemoteModelManager.getInstance();
                if (!Tasks.await(mgr.isModelDownloaded(m), 20, TimeUnit.SECONDS)) {
                    try {
                        Tasks.await(mgr.download(m, new DownloadConditions.Builder().build()), 5, TimeUnit.MINUTES);
                    } catch (Exception e) {
                        throw new Exception("인식 자료를 내려받지 못했습니다. 인터넷 연결을 확인하세요.");
                    }
                }
                if (recognizer == null || !lang.equals(recognizerLang)) {
                    if (recognizer != null) recognizer.close();
                    recognizer = DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(m).build());
                    recognizerLang = lang;
                }
                JSONArray lines = call.getArray("lines", new JSArray());
                JSArray texts = new JSArray();
                for (int i = 0; i < lines.length(); i++) {
                    JSONArray strokes = lines.getJSONArray(i);
                    Ink.Builder ink = Ink.builder();
                    for (int s = 0; s < strokes.length(); s++) {
                        JSONArray p = strokes.getJSONArray(s);
                        Ink.Stroke.Builder sb = Ink.Stroke.builder();
                        for (int k = 0; k + 1 < p.length(); k += 2) sb.addPoint(Ink.Point.create((float) p.getDouble(k), (float) p.getDouble(k + 1)));
                        ink.addStroke(sb.build());
                    }
                    RecognitionResult r = Tasks.await(recognizer.recognize(ink.build()), 30, TimeUnit.SECONDS);
                    texts.put(r.getCandidates().isEmpty() ? "" : r.getCandidates().get(0).getText());
                }
                call.resolve(new JSObject().put("texts", texts));
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "손글씨를 읽지 못했습니다." : e.getMessage());
            }
        });
    }
}
