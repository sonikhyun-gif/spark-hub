package com.sparkhub.cloudnote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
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
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FileWriter
import java.io.IOException
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * 녹음 한 번의 상태. 화면(RecorderPlugin)이 주기적으로 읽어 간다.
 * 받아쓴 문장은 메모리와 함께 곁 파일(<id>.jsonl)에도 바로 적어, 앱이 죽어도 다음에 켤 때 되살린다.
 */
class RecSession(val id: String, val noteId: String, val subId: String, val lang: String, val dir: File) {
    class Seg(val t: Long, val x: String)

    val startedAt = System.currentTimeMillis()
    private val t0 = SystemClock.elapsedRealtime()
    val segs = CopyOnWriteArrayList<Seg>()
    @Volatile var running = true
    @Volatile var partial = ""
    @Volatile var partialAt = 0L
    @Volatile var silenced = false      // 통화 등으로 시스템이 마이크 소리를 막고 있다
    @Volatile var engine = "starting"   // starting | downloading | advanced | basic | none
    @Volatile var note = ""             // 받아쓰기가 안 될 때의 까닭
    @Volatile var error = ""            // 녹음 자체가 실패한 까닭
    val done = CountDownLatch(1)
    private val side = FileWriter(File(dir, "$id.jsonl"), true)

    init {
        line(JSONObject().put("id", id).put("noteId", noteId).put("subId", subId).put("at", startedAt))
    }

    fun elapsed() = SystemClock.elapsedRealtime() - t0

    @Synchronized private fun line(o: JSONObject) {
        try { side.write(o.toString() + "\n"); side.flush() } catch (e: IOException) { /* 디스크가 찼을 때. 메모리에는 남는다 */ }
    }

    fun add(t: Long, text: String) {
        val x = text.trim()
        if (x.isEmpty()) return
        segs.add(Seg(t, x))
        line(JSONObject().put("t", t).put("x", x))
    }

    fun end() {
        line(JSONObject().put("end", elapsed()))
        try { side.close() } catch (e: IOException) { /* 이미 닫힘 */ }
    }
}

/**
 * 마이크 소리를 16kHz 모노로 받아 (1) AAC 파일로 저장하고 (2) 같은 소리를 기기 안의 음성 인식에 흘려 받아쓴다.
 * 포그라운드 서비스라 화면을 끄거나 다른 앱으로 가도, 전화가 와도 녹음이 이어진다.
 * 통화 중에는 Android 가 일반 앱의 마이크 소리를 무음으로 바꾼다. 그때도 녹음은 끊지 않고, 통화가 끝나면 소리가 다시 담긴다.
 */
class RecorderService : Service() {
    companion object {
        const val ACTION_START = "com.sparkhub.cloudnote.REC_START"
        const val ACTION_STOP = "com.sparkhub.cloudnote.REC_STOP"
        private const val RATE = 16000
        private const val CHANNEL = "rec"
        private const val NOTE_ID = 4711

        @Volatile var session: RecSession? = null

        fun dir(ctx: Context): File = File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, "recordings").apply { mkdirs() }

        /** 녹음 파일. 정상 종료면 m4a, 도중에 죽었으면 aac 가 남아 있다. */
        fun audioFile(ctx: Context, id: String): File? =
            listOf("m4a", "aac").map { File(dir(ctx), "$id.$it") }.firstOrNull { it.exists() && it.length() > 0 }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val feed = LinkedBlockingQueue<ByteArray>(150)   // 인식기로 갈 소리(100ms 조각, 최대 15초분)
    private var wake: PowerManager.WakeLock? = null
    private var worker: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> begin(intent)
            ACTION_STOP -> finish()
            else -> if (session == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun begin(i: Intent) {
        if (session?.running == true) return
        val s = RecSession(i.getStringExtra("id") ?: return, i.getStringExtra("noteId") ?: "", i.getStringExtra("subId") ?: "",
            i.getStringExtra("lang") ?: "ko-KR", dir(this))
        session = s
        try {
            ServiceCompat.startForeground(this, NOTE_ID, notification(),
                if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
        } catch (e: Exception) {
            s.error = "녹음을 시작하지 못했습니다: " + (e.message ?: e.javaClass.simpleName)
            s.running = false; s.end(); s.done.countDown(); stopSelf(); return
        }
        wake = (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cloudnote:rec").apply { acquire() }
        feed.clear()
        val speech = scope.launch { speechLoop(s) }
        worker = thread(name = "rec-audio") { record(s, speech) }
    }

    private fun finish() {
        val s = session
        if (s == null) { stopSelf(); return }
        s.running = false   // 녹음 스레드가 마무리하고 서비스를 내린다
    }

    private fun notification(): Notification {
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel(CHANNEL, "녹음", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1,
            Intent(this, RecorderService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("클라우드 노트 녹음 중")
            .setContentText("전화가 와도 녹음은 이어집니다.")
            .setOngoing(true).setUsesChronometer(true).setWhen(System.currentTimeMillis())
            .setContentIntent(open)
            .addAction(0, "녹음 끝내기", stop)
            .build()
    }

    // ---------- 녹음 ----------
    private fun newRecord(s: RecSession): AudioRecord {
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val r = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 4, RATE * 2))
        if (r.state != AudioRecord.STATE_INITIALIZED) { r.release(); throw IOException("마이크를 열지 못했습니다.") }
        if (Build.VERSION.SDK_INT >= 29) {
            // 통화 등으로 소리가 막혔는지 알려 준다. 막혀도 녹음은 계속 돈다(무음이 들어온다).
            r.registerAudioRecordingCallback(Executors.newSingleThreadExecutor(), object : AudioManager.AudioRecordingCallback() {
                override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
                    val mine = configs.firstOrNull { it.clientAudioSessionId == r.audioSessionId }
                    if (mine != null) s.silenced = mine.isClientSilenced
                }
            })
        }
        r.startRecording()
        if (r.recordingState != AudioRecord.RECORDSTATE_RECORDING) { r.release(); throw IOException("마이크를 다른 앱이 쓰고 있습니다.") }
        return r
    }

    private fun record(s: RecSession, speech: Job) {
        val aac = File(s.dir, s.id + ".aac")
        var rec: AudioRecord? = null
        var enc: AacWriter? = null
        try {
            enc = AacWriter(aac, RATE)
            rec = newRecord(s)
            val buf = ByteArray(RATE * 2 / 10)   // 100ms
            val gain = AutoGain()
            var bad = 0
            while (s.running) {
                val n = rec!!.read(buf, 0, buf.size)
                if (n > 0) {
                    bad = 0
                    gain.apply(buf, n)
                    enc.write(buf, n)
                    feed.offer(buf.copyOf(n))   // 인식기가 밀려 꽉 찼으면 그 조각은 받아쓰기에서만 빠진다(파일에는 남는다)
                } else {
                    // 오디오 장치가 바뀌거나 시스템 오디오가 다시 떴다. 녹음을 끝내지 않고 마이크를 다시 연다.
                    if (++bad > 60) throw IOException("마이크에서 소리를 받지 못했습니다.")
                    try { rec.release() } catch (e: Exception) { /* 이미 해제됨 */ }
                    Thread.sleep(500)
                    rec = try { newRecord(s) } catch (e: IOException) { null }
                    while (rec == null && s.running && ++bad <= 60) { Thread.sleep(500); rec = try { newRecord(s) } catch (e: IOException) { null } }
                    if (rec == null) throw IOException("마이크를 다시 열지 못했습니다.")
                }
            }
        } catch (e: Throwable) {
            if (s.error.isEmpty()) s.error = e.message ?: "녹음 중 오류가 났습니다."
        } finally {
            s.running = false
            try { rec?.stop() } catch (e: Exception) { /* 시작 전에 실패 */ }
            try { rec?.release() } catch (e: Exception) { /* 이미 해제됨 */ }
            try { enc?.close() } catch (e: Exception) { /* 남은 조각은 버린다 */ }
            // 마지막 말이 글자로 나올 때까지 잠깐 기다린다.
            val end = SystemClock.elapsedRealtime() + 6000
            while (speech.isActive && SystemClock.elapsedRealtime() < end) Thread.sleep(100)
            speech.cancel()
            if (s.partial.isNotBlank()) { s.add(s.partialAt, s.partial); s.partial = "" }
            toM4a(aac, File(s.dir, s.id + ".m4a"))
            s.end()
            try { wake?.release() } catch (e: Exception) { /* 이미 풀림 */ }
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            s.done.countDown()
            stopSelf()
        }
    }

    /** 끝난 녹음을 어디서나 열리는 m4a 로 옮겨 담는다(다시 압축하지 않는다). 실패하면 aac 를 그대로 둔다. */
    private fun toM4a(src: File, dst: File) {
        if (!src.exists() || src.length() == 0L) return
        val ex = MediaExtractor()
        var mux: MediaMuxer? = null
        try {
            ex.setDataSource(src.path)
            if (ex.trackCount < 1) return
            ex.selectTrack(0)
            mux = MediaMuxer(dst.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val track = mux.addTrack(ex.getTrackFormat(0))
            mux.start()
            val buf = ByteBuffer.allocate(64 * 1024)
            val info = MediaCodec.BufferInfo()
            var n = 0L
            while (true) {
                val size = ex.readSampleData(buf, 0)
                if (size < 0) break
                info.set(0, size, if (ex.sampleTime >= 0) ex.sampleTime else n * 1024 * 1_000_000L / RATE, MediaCodec.BUFFER_FLAG_KEY_FRAME)
                mux.writeSampleData(track, buf, info)
                n++
                ex.advance()
            }
            mux.stop(); mux.release(); mux = null
            src.delete()
        } catch (e: Throwable) {
            try { mux?.release() } catch (x: Exception) { /* 시작 전 */ }
            dst.delete()
        } finally {
            ex.release()
        }
    }

    // ---------- 받아쓰기 ----------
    private suspend fun pick(s: RecSession, modes: List<Int>): Pair<SpeechRecognizer, Int>? {
        for (mode in modes) {
            if (mode == SpeechRecognizerOptions.Mode.MODE_BASIC && Build.VERSION.SDK_INT < 31) continue
            var c: SpeechRecognizer? = null
            try {
                c = SpeechRecognition.getClient(speechRecognizerOptions {
                    locale = Locale.forLanguageTag(s.lang)
                    preferredMode = mode
                })
                var st = c.checkStatus()
                if (st == FeatureStatus.DOWNLOADABLE || st == FeatureStatus.DOWNLOADING) {
                    s.engine = "downloading"
                    c.download().collect { if (it is DownloadStatus.DownloadFailed) throw it.e }
                    st = c.checkStatus()
                }
                if (st == FeatureStatus.AVAILABLE) return c to mode
                c.close()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                s.note = e.message ?: e.javaClass.simpleName
                try { c?.close() } catch (x: Exception) { /* 닫는 중 오류 */ }
            }
        }
        return null
    }

    private suspend fun speechLoop(s: RecSession) {
        val adv = SpeechRecognizerOptions.Mode.MODE_ADVANCED
        val basic = SpeechRecognizerOptions.Mode.MODE_BASIC
        var cur = pick(s, listOf(adv, basic))
        if (cur == null) { s.engine = "none"; if (s.note.isEmpty()) s.note = "이 기기에서는 받아쓰기를 쓸 수 없습니다."; return }
        val format = AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        var fails = 0
        try {
            while (true) {
                val (client, mode) = cur!!
                s.engine = if (mode == adv) "advanced" else "basic"
                val pipe = ParcelFileDescriptor.createPipe()
                val out = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
                val src = AudioSource.fromPfd(pipe[0], AudioSource.Mode.STREAMING, format)
                val pumping = AtomicBoolean(true)
                // 녹음 스레드가 넣어 둔 소리를 인식기로 옮긴다. 녹음이 끝나면 남은 것을 다 보내고 닫아, 마지막 말까지 받아쓰게 한다.
                val pump = thread(name = "rec-feed") {
                    try {
                        while (pumping.get()) {
                            val b = feed.poll(200, TimeUnit.MILLISECONDS)
                            if (b != null) out.write(b) else if (!s.running) break
                        }
                    } catch (e: Exception) { /* 인식기가 먼저 닫았다 */ }
                    try { out.close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                var got = false
                var code = 0
                try {
                    client.startRecognition(speechRecognizerRequest { audioSource = src }).collect { r ->
                        when (r) {
                            is SpeechRecognizerResponse.PartialTextResponse -> {
                                if (s.partial.isEmpty() && r.text.isNotBlank()) s.partialAt = s.elapsed()
                                s.partial = r.text
                            }
                            is SpeechRecognizerResponse.FinalTextResponse -> {
                                s.add(if (s.partial.isEmpty()) s.elapsed() else s.partialAt, r.text)
                                s.partial = ""
                                if (r.text.isNotBlank()) { got = true; s.note = "" }
                            }
                            is SpeechRecognizerResponse.ErrorResponse -> { code = r.e.errorCode; s.note = r.e.message ?: "받아쓰기 오류 ${r.e.errorCode}" }
                            else -> {}
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    code = (e as? GenAiException)?.errorCode ?: -1
                    s.note = e.message ?: e.javaClass.simpleName
                } finally {
                    pumping.set(false)
                    try { src.close() } catch (e: Exception) { /* 이미 닫힘 */ }
                    try { pipe[0].close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                // 문장이 확정되기 전에 인식이 끊겼으면 그때까지 들은 것을 남긴다.
                if (s.partial.isNotBlank()) { s.add(s.partialAt, s.partial); s.partial = "" }
                if (!s.running) break
                // 인식기는 조용하거나(통화 중 무음 포함) 오류가 나면 스스로 끝난다. 녹음이 도는 동안에는 계속 다시 건다.
                fails = if (got) 0 else fails + 1
                val blocked = code == GenAiException.ErrorCode.BACKGROUND_USE_BLOCKED || code == GenAiException.ErrorCode.NOT_AVAILABLE ||
                    code == GenAiException.ErrorCode.NOT_SUPPORTED || code == GenAiException.ErrorCode.PER_APP_BATTERY_USE_QUOTA_EXCEEDED
                if (mode == adv && (blocked || fails >= 4)) {
                    // 폰 AI 방식은 앱이 화면에 없을 때 막힐 수 있다. 그럴 때는 기본 방식으로 바꿔 이어 간다.
                    val alt = pick(s, listOf(basic))
                    if (alt != null) { try { client.close() } catch (e: Exception) { /* 닫는 중 오류 */ }; cur = alt; fails = 0 }
                }
                delay(minOf(300L shl minOf(fails, 4), 5000L))
            }
        } finally {
            val c = cur?.first
            if (c != null) {
                try { withTimeoutOrNull(1500) { c.stopRecognition() } } catch (e: Throwable) { /* 이미 멈춤 */ }
                try { c.close() } catch (e: Exception) { /* 닫는 중 오류 */ }
            }
        }
    }

    override fun onDestroy() {
        session?.running = false
        scope.cancel()
        super.onDestroy()
    }
}

/**
 * 작게 들어온 목소리를 키운다. 멀리 앉은 사람의 말도 받아쓰기가 알아듣고, 녹음을 들을 때도 잘 들리게 한다.
 * 말소리가 있는 조각의 크기를 보고 배율을 천천히 올리고(최대 12배), 소리가 커져 깨질 것 같으면 바로 내린다.
 * 조용한 구간에서는 배율을 바꾸지 않아, 말이 없을 때 잡음만 점점 커지는 일을 막는다.
 */
class AutoGain {
    private var g = 1f
    fun apply(buf: ByteArray, len: Int) {
        val n = len / 2
        if (n == 0) return
        var sum = 0.0
        var peak = 0
        for (i in 0 until n) {
            val v = (buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xFF)
            sum += v.toDouble() * v
            val a = if (v < 0) -v else v
            if (a > peak) peak = a
        }
        val rms = Math.sqrt(sum / n).toFloat()
        if (rms > NOISE) {
            val want = (TARGET / rms).coerceIn(1f, MAX)
            g += (want - g) * if (want > g) 0.08f else 0.3f   // 올릴 때는 1~2초에 걸쳐, 내릴 때는 빨리
        }
        if (peak * g > LIMIT) g = (LIMIT / peak).coerceAtLeast(1f)   // 깨지기 전에 바로 낮춘다
        if (g <= 1.01f) return
        for (i in 0 until n) {
            val v = (buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xFF)
            val o = (v * g).toInt().coerceIn(-32768, 32767)
            buf[2 * i] = o.toByte(); buf[2 * i + 1] = (o shr 8).toByte()
        }
    }
    private companion object {
        const val TARGET = 3300f   // 맞추려는 말소리 크기(최대의 약 10%, -20dB)
        const val NOISE = 60f      // 이보다 작으면 말이 없는 것으로 본다
        const val MAX = 12f
        const val LIMIT = 29000f
    }
}

/** 16비트 PCM 을 AAC(ADTS)로 눌러 파일에 이어 쓴다. 조각마다 머리가 붙어 있어, 도중에 앱이 죽어도 그때까지의 소리는 재생된다. */
class AacWriter(file: File, private val rate: Int) {
    private val out = BufferedOutputStream(FileOutputStream(file, true), 16 * 1024)
    private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    private val info = MediaCodec.BufferInfo()
    private var samples = 0L
    private var sinceFlush = 0

    init {
        val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 1)
        f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        f.setInteger(MediaFormat.KEY_BIT_RATE, 32000)   // 말소리에 충분하다. 1시간에 약 14MB
        f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16 * 1024)
        codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
    }

    fun write(pcm: ByteArray, len: Int) {
        var off = 0
        while (off < len) {
            val i = codec.dequeueInputBuffer(10_000)
            if (i >= 0) {
                val b = codec.getInputBuffer(i)!!
                b.clear()
                val n = minOf(b.remaining(), len - off)
                b.put(pcm, off, n)
                codec.queueInputBuffer(i, 0, n, samples * 1_000_000L / rate, 0)
                samples += n / 2; off += n
            }
            drain(false)
        }
        if (++sinceFlush >= 20) { sinceFlush = 0; out.flush() }   // 2초마다 디스크로
    }

    private fun drain(end: Boolean) {
        var idle = 0
        while (true) {
            val o = codec.dequeueOutputBuffer(info, if (end) 10_000 else 0)
            if (o >= 0) {
                if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                    val b = codec.getOutputBuffer(o)!!
                    val data = ByteArray(info.size)
                    b.position(info.offset); b.get(data)
                    out.write(adts(info.size + 7)); out.write(data)
                }
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
            } else if (o == MediaCodec.INFO_TRY_AGAIN_LATER) {
                if (!end || ++idle > 50) return
            }
        }
    }

    private fun adts(len: Int): ByteArray {
        val freq = when (rate) { 48000 -> 3; 44100 -> 4; 32000 -> 5; 24000 -> 6; 22050 -> 7; 16000 -> 8; else -> 11 }
        return byteArrayOf(
            0xFF.toByte(), 0xF1.toByte(),
            ((1 shl 6) or (freq shl 2)).toByte(),            // AAC LC, 표본율, 채널 윗자리 0
            ((1 shl 6) or (len shr 11)).toByte(),            // 모노
            ((len and 0x7FF) shr 3).toByte(),
            (((len and 7) shl 5) or 0x1F).toByte(),
            0xFC.toByte())
    }

    fun close() {
        try {
            val i = codec.dequeueInputBuffer(100_000)
            if (i >= 0) { codec.queueInputBuffer(i, 0, 0, samples * 1_000_000L / rate, MediaCodec.BUFFER_FLAG_END_OF_STREAM); drain(true) }
        } finally {
            try { codec.stop() } catch (e: Exception) { /* 이미 멈춤 */ }
            codec.release()
            out.close()
        }
    }
}
