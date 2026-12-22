package com.sparkhub.cloudnote;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.genai.common.DownloadCallback;
import com.google.mlkit.genai.common.FeatureStatus;
import com.google.mlkit.genai.common.GenAiException;
import com.google.mlkit.genai.prompt.GenerateContentRequest;
import com.google.mlkit.genai.prompt.GenerateContentResponse;
import com.google.mlkit.genai.prompt.Generation;
import com.google.mlkit.genai.prompt.TextPart;
import com.google.mlkit.genai.prompt.java.GenerativeModelFutures;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 휴대폰 안의 AI(Gemini Nano, ML Kit GenAI Prompt API)로 글을 처리한다. 글은 기기 밖으로 나가지 않는다.
 * 지원하는 기기(Galaxy S24 이후 등)에서만 되고, 그 밖의 기기는 status 가 unavailable 이다.
 * 글을 다른 앱으로 넘기는 공유 창도 여기서 띄운다.
 */
@CapacitorPlugin(name = "PhoneAi")
public class PhoneAiPlugin extends Plugin {
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private GenerativeModelFutures model;

    private synchronized GenerativeModelFutures model() {
        if (model == null) model = GenerativeModelFutures.from(Generation.INSTANCE.getClient());
        return model;
    }

    private String statusName() {
        try {
            int s = model().checkStatus().get(15, TimeUnit.SECONDS);
            if (s == FeatureStatus.AVAILABLE) return "available";
            if (s == FeatureStatus.DOWNLOADING) return "downloading";
            if (s == FeatureStatus.DOWNLOADABLE) return "downloadable";
        } catch (Throwable e) {
            // AICore 가 없거나 지원하지 않는 기기
        }
        return "unavailable";
    }

    /** -> { status: available | downloading | downloadable | unavailable } */
    @PluginMethod
    public void status(final PluginCall call) {
        pool.execute(() -> call.resolve(new JSObject().put("status", statusName())));
    }

    /** 모델을 미리 내려받기 시작한다. 끝나기를 기다리지 않는다. */
    @PluginMethod
    public void download(final PluginCall call) {
        pool.execute(() -> {
            try {
                if ("downloadable".equals(statusName())) {
                    model().download(new DownloadCallback() {
                        @Override public void onDownloadStarted(long bytes) {}
                        @Override public void onDownloadProgress(long bytes) {}
                        @Override public void onDownloadCompleted() {}
                        @Override public void onDownloadFailed(GenAiException e) {}
                    });
                }
            } catch (Throwable e) {
                // 다음에 다시 시도한다
            }
            call.resolve();
        });
    }

    /** { prompt } -> { text } */
    @PluginMethod
    public void generate(final PluginCall call) {
        pool.execute(() -> {
            try {
                String prompt = call.getString("prompt", "");
                GenerateContentResponse r = model()
                    .generateContent(new GenerateContentRequest.Builder(new TextPart(prompt)).build())
                    .get(90, TimeUnit.SECONDS);
                String text = r.getCandidates().isEmpty() ? "" : r.getCandidates().get(0).getText();
                call.resolve(new JSObject().put("text", text == null ? "" : text));
            } catch (Throwable e) {
                Throwable c = e.getCause() == null ? e : e.getCause();
                call.reject(c.getMessage() == null ? "폰 AI가 답하지 못했습니다." : c.getMessage());
            }
        });
    }

    /** { title, text } 를 Android 공유 창으로 넘긴다 (Claude, Gemini, ChatGPT 등 설치한 앱을 고른다). */
    @PluginMethod
    public void share(PluginCall call) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_SUBJECT, call.getString("title", ""));
        send.putExtra(Intent.EXTRA_TEXT, call.getString("text", ""));
        getActivity().startActivity(Intent.createChooser(send, "AI 앱으로 보내기"));
        call.resolve();
    }
}
