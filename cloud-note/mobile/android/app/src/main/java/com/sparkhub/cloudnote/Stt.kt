package com.sparkhub.cloudnote

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.common.GenAiException
import com.google.mlkit.genai.common.audio.AudioSource
import com.google.mlkit.genai.speechrecognition.SpeechRecognition
import com.google.mlkit.genai.speechrecognition.SpeechRecognizer
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerResponse
import com.google.mlkit.genai.speechrecognition.speechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.speechRecognizerRequest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private typealias PlatformRecognizer = android.speech.SpeechRecognizer

/**
 * 휴대폰 안에서 도는 받아쓰기 엔진 하나. 소리는 pfd(16kHz 16비트 모노 PCM)로 받는다.
 * run 은 인식 한 차례가 끝나거나 실패할 때까지 기다렸다가 0(정상 종료) 또는 오류 번호를 돌려준다.
 * 엔진은 모두 기기 안에서만 돈다. 소리를 밖으로 보내는 인식기는 쓰지 않는다.
 */
interface Stt {
    val name: String
    suspend fun run(s: RecSession, pfd: ParcelFileDescriptor): Int
    fun close()
}

fun statusName(st: Int) = when (st) {
    FeatureStatus.AVAILABLE -> "쓸 수 있음"
    FeatureStatus.DOWNLOADABLE -> "모델을 받아야 함"
    FeatureStatus.DOWNLOADING -> "모델 받는 중"
    FeatureStatus.UNAVAILABLE -> "이 기기에서 지원하지 않음"
    else -> "상태 $st"
}

fun errText(e: Throwable) = (if (e is GenAiException) "오류 ${e.errorCode}: " else "") + (e.message ?: e.javaClass.simpleName)

/** 구글 ML Kit GenAI 음성 인식(베타). 고급(폰 AI) 또는 기본 방식. */
class MlKitStt(private val client: SpeechRecognizer, private val advanced: Boolean) : Stt {
    override val name = if (advanced) "advanced" else "basic"
    private val format = AudioFormat.Builder().setSampleRate(16000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()

    override suspend fun run(s: RecSession, pfd: ParcelFileDescriptor): Int {
        val src = AudioSource.fromPfd(pfd, AudioSource.Mode.STREAMING, format)
        var code = 0
        try {
            client.startRecognition(speechRecognizerRequest { audioSource = src }).collect { r ->
                when (r) {
                    is SpeechRecognizerResponse.PartialTextResponse -> s.hear(r.text)
                    is SpeechRecognizerResponse.FinalTextResponse -> s.commit(r.text)
                    is SpeechRecognizerResponse.ErrorResponse -> { code = if (r.e.errorCode == 0) -1 else r.e.errorCode; s.note = errText(r.e) }
                    else -> {}
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            code = (e as? GenAiException)?.errorCode?.takeIf { it != 0 } ?: -1
            s.note = errText(e)
        } finally {
            try { src.close() } catch (e: Exception) { /* 이미 닫힘 */ }
        }
        return code
    }

    override fun close() {
        try { client.close() } catch (e: Exception) { /* 닫는 중 오류 */ }
    }

    companion object {
        /** 쓸 수 있으면 엔진을, 아니면 null 을 준다. 모델을 받아야 하면 받는 동안 기다린다(녹음은 그사이에도 돈다). */
        suspend fun open(s: RecSession, advanced: Boolean): MlKitStt? {
            val label = if (advanced) "구글 고급" else "구글 기본"
            if (!advanced && Build.VERSION.SDK_INT < 31) { s.log("$label: Android 12 이상 필요"); return null }
            var c: SpeechRecognizer? = null
            try {
                c = SpeechRecognition.getClient(speechRecognizerOptions {
                    locale = Locale.forLanguageTag(s.lang)
                    preferredMode = if (advanced) SpeechRecognizerOptions.Mode.MODE_ADVANCED else SpeechRecognizerOptions.Mode.MODE_BASIC
                })
                var st = c.checkStatus()
                s.log("$label: ${statusName(st)}")
                if (st == FeatureStatus.DOWNLOADABLE || st == FeatureStatus.DOWNLOADING) {
                    s.engine = "downloading"
                    // 모델이 크면 오래 걸린다. 5분 안에 안 끝나면 다른 엔진으로 넘어가고, 받기는 뒤에서 이어진다.
                    val ok = withTimeoutOrNull(5 * 60_000L) { c.download().collect { if (it is DownloadStatus.DownloadFailed) throw it.e }; true }
                    st = c.checkStatus()
                    s.log("$label: 모델 받기 ${if (ok == null) "5분 넘음" else "끝"}, ${statusName(st)}")
                }
                if (st == FeatureStatus.AVAILABLE) return MlKitStt(c, advanced)
                c.close()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                s.log("$label: ${errText(e)}")
                try { c?.close() } catch (x: Exception) { /* 닫는 중 오류 */ }
            }
            return null
        }
    }
}

/** Android 에 들어 있는 기기 내 음성 인식기(Android 13 이상). 구글 방식이 안 되는 기기에서 쓴다. */
class PlatformStt(private val ctx: Context, private val lang: String) : Stt {
    override val name = "platform"
    private var rec: PlatformRecognizer? = null

    private fun intent(pfd: ParcelFileDescriptor?) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        if (pfd != null && Build.VERSION.SDK_INT >= 33) {
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pfd)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16000)
            // 한 문장에서 끝내지 않고, 소리가 이어지는 동안 문장마다 결과를 준다.
            putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
        }
    }

    private fun best(b: Bundle?) = b?.getStringArrayList(PlatformRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    override suspend fun run(s: RecSession, pfd: ParcelFileDescriptor): Int = withContext(Dispatchers.Main) {
        val r = rec ?: PlatformRecognizer.createOnDeviceSpeechRecognizer(ctx).also { rec = it }
        val code = suspendCancellableCoroutine { cont ->
            val done = AtomicBoolean(false)
            fun finish(c: Int) { if (done.compareAndSet(false, true)) cont.resume(c) }
            r.setRecognitionListener(object : RecognitionListener {
                override fun onPartialResults(b: Bundle?) { s.hear(best(b)) }
                override fun onSegmentResults(b: Bundle) { s.commit(best(b)) }
                override fun onResults(b: Bundle?) { s.commit(best(b)); finish(0) }
                override fun onEndOfSegmentedSession() { finish(0) }
                override fun onError(error: Int) { finish(1000 + error) }
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            cont.invokeOnCancellation { try { r.cancel() } catch (e: Exception) { /* 이미 멈춤 */ } }
            try { r.startListening(intent(pfd)) } catch (e: Exception) { s.note = e.message ?: e.javaClass.simpleName; finish(-1) }
        }
        when (code) {
            0, 1000 + PlatformRecognizer.ERROR_NO_MATCH, 1000 + PlatformRecognizer.ERROR_SPEECH_TIMEOUT -> 0   // 말이 없었을 뿐이다
            1000 + PlatformRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
                // 한국어 인식 모델이 폰에 없다. 받기를 걸어 두고 다음 차례에 다시 해 본다.
                s.note = "한국어 인식 모델을 받는 중입니다. 받은 뒤부터 받아쓰기가 됩니다."
                try { r.triggerModelDownload(intent(null)) } catch (e: Exception) { /* 받기를 지원하지 않는 인식기 */ }
                code
            }
            else -> { s.note = "Android 인식기 오류 ${code - 1000}" + (PLATFORM_ERR[code - 1000]?.let { " ($it)" } ?: ""); code }
        }
    }

    override fun close() {
        val r = rec ?: return
        rec = null
        CoroutineScope(Dispatchers.Main).launch { try { r.destroy() } catch (e: Exception) { /* 이미 없음 */ } }
    }

    companion object {
        val PLATFORM_ERR = mapOf(1 to "네트워크 시간 초과", 2 to "네트워크", 3 to "소리 입력", 4 to "인식 서비스", 5 to "앱 쪽", 6 to "말 없음",
            7 to "알아듣지 못함", 8 to "인식기가 바쁨", 9 to "권한 없음", 10 to "요청이 너무 많음", 11 to "서비스 연결 끊김",
            12 to "지원하지 않는 언어", 13 to "언어 모델 없음", 14 to "모델 받기를 할 수 없음", 15 to "지원하지 않는 기능")

        fun available(ctx: Context) = Build.VERSION.SDK_INT >= 33 && PlatformRecognizer.isOnDeviceRecognitionAvailable(ctx)

        fun open(s: RecSession, ctx: Context): PlatformStt? {
            if (Build.VERSION.SDK_INT < 33) { s.log("Android 인식기: Android 13 이상 필요"); return null }
            if (!PlatformRecognizer.isOnDeviceRecognitionAvailable(ctx)) { s.log("Android 인식기: 기기 내 인식기가 없음"); return null }
            s.log("Android 인식기: 있음")
            return PlatformStt(ctx, s.lang)
        }
    }
}

/** 설정의 「받아쓰기 점검」: 이 폰에서 어떤 받아쓰기를 쓸 수 있는지 살펴 글로 돌려준다. 받을 모델이 있으면 받기를 걸어 둔다. */
suspend fun sttCheck(ctx: Context, lang: String): String {
    val out = StringBuilder()
    fun line(t: String) { out.append(t).append('\n') }
    line("기기: ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})" +
        if (Build.VERSION.SDK_INT >= 31) ", 칩 ${Build.SOC_MANUFACTURER} ${Build.SOC_MODEL}" else "")
    line("언어: $lang")
    for ((label, pkg) in listOf("폰 AI(AICore)" to "com.google.android.aicore", "구글 음성 서비스" to "com.google.android.tts",
        "Android System Intelligence" to "com.google.android.as", "구글 앱" to "com.google.android.googlequicksearchbox")) {
        val v = try { ctx.packageManager.getPackageInfo(pkg, 0).versionName } catch (e: Exception) { null }
        line("$label: ${v ?: "없음"}")
    }
    for (advanced in listOf(true, false)) {
        val label = if (advanced) "구글 고급 방식" else "구글 기본 방식"
        if (!advanced && Build.VERSION.SDK_INT < 31) { line("$label: Android 12 이상 필요"); continue }
        var c: SpeechRecognizer? = null
        try {
            c = SpeechRecognition.getClient(speechRecognizerOptions {
                locale = Locale.forLanguageTag(lang)
                preferredMode = if (advanced) SpeechRecognizerOptions.Mode.MODE_ADVANCED else SpeechRecognizerOptions.Mode.MODE_BASIC
            })
            val st = withTimeoutOrNull(20_000) { c.checkStatus() }
            if (st == null) line("$label: 20초 안에 답이 없음")
            else if (st == FeatureStatus.DOWNLOADABLE) {
                // 받기를 걸고 20초만 지켜본다. 받기는 뒤에서 이어진다.
                var last = "받기 시작"
                val cl = c
                try {
                    withTimeoutOrNull(20_000) {
                        cl.download().collect {
                            last = when (it) {
                                is DownloadStatus.DownloadFailed -> "받기 실패 ${errText(it.e)}"
                                is DownloadStatus.DownloadCompleted -> "받기 끝"
                                else -> "받는 중"
                            }
                        }
                    }
                } catch (e: CancellationException) { throw e } catch (e: Throwable) { last = "받기 실패 ${errText(e)}" }
                line("$label: ${statusName(st)} → $last → ${statusName(cl.checkStatus())}")
            } else line("$label: ${statusName(st)}")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            line("$label: ${errText(e)}")
        } finally {
            try { c?.close() } catch (e: Exception) { /* 닫는 중 오류 */ }
        }
    }
    line("Android 인식기: " + (if (PlatformRecognizer.isRecognitionAvailable(ctx)) "있음" else "없음") +
        ", 기기 내 인식기 " + (if (Build.VERSION.SDK_INT >= 31 && PlatformRecognizer.isOnDeviceRecognitionAvailable(ctx)) "있음" else "없음") +
        ", 기본 " + (Settings.Secure.getString(ctx.contentResolver, "voice_recognition_service") ?: "?"))
    val services = ctx.packageManager.queryIntentServices(Intent("android.speech.RecognitionService"), 0).map { it.serviceInfo.packageName }
    line("인식 서비스: " + services.joinToString(", ").ifEmpty { "없음" })
    if (PlatformStt.available(ctx)) {
        val text = withTimeoutOrNull(8000) {
            withContext(Dispatchers.Main) {
                suspendCancellableCoroutine { cont ->
                    val r = PlatformRecognizer.createOnDeviceSpeechRecognizer(ctx)
                    val done = AtomicBoolean(false)
                    fun finish(t: String) { if (done.compareAndSet(false, true)) { try { r.destroy() } catch (e: Exception) { /* 이미 없음 */ }; cont.resume(t) } }
                    val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    try {
                        r.checkRecognitionSupport(i, ctx.mainExecutor, object : RecognitionSupportCallback {
                            override fun onSupportResult(sup: RecognitionSupport) {
                                val state = when {
                                    sup.installedOnDeviceLanguages.contains(lang) -> "깔려 있음"
                                    sup.pendingOnDeviceLanguages.contains(lang) -> "받는 중"
                                    sup.supportedOnDeviceLanguages.contains(lang) -> "받을 수 있음(받기를 걸었습니다)"
                                    else -> "지원 목록에 없음"
                                }
                                if (state.startsWith("받을 수")) try { r.triggerModelDownload(i) } catch (e: Exception) { /* 지원 안 함 */ }
                                finish("$state. 깔린 언어 ${sup.installedOnDeviceLanguages.size}개, 받을 수 있는 언어 ${sup.supportedOnDeviceLanguages.size}개")
                            }
                            override fun onError(error: Int) { finish("확인 오류 $error") }
                        })
                    } catch (e: Exception) { finish("확인 실패 ${e.message}") }
                }
            }
        }
        line("Android 기기 내 한국어: " + (text ?: "8초 안에 답이 없음"))
    }
    return out.toString().trim()
}
