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
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.google.mlkit.genai.common.GenAiException
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FileWriter
import java.io.IOException
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * 녹음 한 번의 상태. 화면(RecorderPlugin)이 주기적으로 읽어 간다.
 * 받아쓴 문장은 메모리와 함께 곁 파일(<id>.jsonl)에도 바로 적어, 앱이 죽어도 다음에 켤 때 되살린다.
 */
class RecSession(val id: String, val noteId: String, val subId: String, val lang: String, val dir: File, sidecar: Boolean = true) {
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
    val trace = CopyOnWriteArrayList<String>()
    val done = CountDownLatch(1)
    // 저장된 녹음을 다시 받아쓸 때는 곁 파일을 쓰지 않는다(sidecar = false).
    private val side = if (sidecar) FileWriter(File(dir, "$id.jsonl"), true) else null
    /** 다시 받아쓸 때는 벽시계 대신 소리 파일 안의 위치를 시각으로 쓴다. */
    @Volatile var clock: (() -> Long)? = null

    init {
        line(JSONObject().put("id", id).put("noteId", noteId).put("subId", subId).put("at", startedAt))
    }

    fun elapsed() = clock?.invoke() ?: (SystemClock.elapsedRealtime() - t0)

    @Synchronized private fun line(o: JSONObject) {
        try { side?.write(o.toString() + "\n"); side?.flush() } catch (e: IOException) { /* 디스크가 찼을 때. 메모리에는 남는다 */ }
    }

    fun add(t: Long, text: String) {
        val x = text.trim()
        if (x.isEmpty()) return
        segs.add(Seg(t, x))
        line(JSONObject().put("t", t).put("x", x))
    }

    /** 아직 확정되지 않은, 듣고 있는 문장 */
    fun hear(text: String) {
        if (partial.isEmpty() && text.isNotBlank()) partialAt = elapsed()
        partial = text
    }

    /** 확정된 문장 */
    fun commit(text: String) {
        add(if (partial.isEmpty()) elapsed() else partialAt, text)
        partial = ""
    }

    fun flushPartial() {
        if (partial.isNotBlank()) add(partialAt, partial)
        partial = ""
    }

    /** 받아쓰기 엔진이 겪은 일을 적어 둔다. 안 될 때 까닭을 화면과 오류 접수에서 볼 수 있게 한다. */
    fun log(text: String) {
        if (trace.size < 40) trace.add("${elapsed() / 1000}초 $text")
    }

    fun end() {
        line(JSONObject().put("end", elapsed()).put("engine", engine).put("note", note).put("trace", trace.joinToString("\n")))
        try { side?.close() } catch (e: IOException) { /* 이미 닫힘 */ }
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
        const val ACTION_HOLD = "com.sparkhub.cloudnote.SYNC_HOLD"         // 화면을 떠난 뒤에도 클라우드에 올리기를 마칠 때까지 앱을 살려 둔다
        const val ACTION_RELEASE = "com.sparkhub.cloudnote.SYNC_RELEASE"
        private const val HOLD_MS = 20 * 60_000L
        @Volatile var alive = false
        private const val RATE = 16000
        private const val CHANNEL = "rec"
        private const val CHANNEL_SYNC = "sync"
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
            ACTION_HOLD -> hold()
            ACTION_RELEASE -> release()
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

    // ---------- 올리기를 마칠 때까지 살려 두기 ----------
    // 동기화는 앱 화면(웹뷰) 안에서 돈다. 화면을 끄거나 다른 앱으로 가도 이 서비스가 떠 있으면 앱이 멈추지 않아 올리기가 이어진다.
    // 화면 쪽이 다 올렸다고 알리면 내린다. 알림이 오지 않아도 20분 뒤에는 스스로 내린다.
    private val main = Handler(Looper.getMainLooper())
    private var holdWake: PowerManager.WakeLock? = null
    private val expire = Runnable { release() }

    private fun hold() {
        main.removeCallbacks(expire)
        main.postDelayed(expire, HOLD_MS)
        if (session?.running == true) return   // 녹음 중이면 이미 떠 있다. 녹음이 끝나면 이어서 붙든다
        try {
            ServiceCompat.startForeground(this, NOTE_ID, syncNotification(),
                if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
        } catch (e: Exception) {
            release(); return   // 백그라운드에서는 시작이 막힐 수 있다. 다음에 앱을 켤 때 이어 올린다
        }
        if (holdWake == null) holdWake = (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cloudnote:sync")
        holdWake?.let { if (it.isHeld) it.release(); it.acquire(HOLD_MS) }
    }

    private fun release() {
        main.removeCallbacks(expire)
        holdWake?.let { if (it.isHeld) it.release() }
        if (session?.running == true) return
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun syncNotification(): Notification {
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel(CHANNEL_SYNC, "클라우드에 올리기", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL_SYNC)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("클라우드 노트")
            .setContentText("노트와 녹음을 클라우드에 올리는 중입니다.")
            .setOngoing(true).setContentIntent(open)
            .build()
    }

    override fun onCreate() { super.onCreate(); alive = true }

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
            s.flushPartial()
            toM4a(aac, File(s.dir, s.id + ".m4a"))
            s.end()
            try { wake?.release() } catch (e: Exception) { /* 이미 풀림 */ }
            s.done.countDown()
            main.post { hold() }   // 녹음 파일과 전사가 클라우드에 올라갈 때까지 떠 있는다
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
    // 엔진 순서: 구글 고급(폰 AI) → 구글 기본 → Android 기기 내 인식기. 모두 폰 안에서만 돈다.
    // 인식은 조용하거나(통화 중 무음 포함) 오류가 나면 스스로 끝나므로, 녹음이 도는 동안에는 계속 다시 건다.
    // 한 엔진이 거푸 실패하거나 막히면 다음 엔진으로 넘어가고, 끝까지 가면 처음부터 다시 돈다.
    private suspend fun open(s: RecSession, k: Int): Stt? = when (k) {
        0 -> MlKitStt.open(s, true)
        1 -> MlKitStt.open(s, false)
        else -> PlatformStt.open(s, this)
    }

    private suspend fun speechLoop(s: RecSession) {
        var k = 0
        var cur: Stt? = null
        var fails = 0
        var misses = 0   // 열리지 않은 엔진 수(연속)
        try {
            while (s.running) {
                if (cur == null) {
                    cur = open(s, k)
                    if (cur == null) {
                        k = (k + 1) % 3
                        if (++misses >= 3) {   // 셋 다 안 열린다. 모델을 받는 중일 수 있으니 좀 있다가 다시 본다
                            misses = 0
                            s.engine = "none"
                            if (s.note.isEmpty()) s.note = "이 폰에서 쓸 수 있는 받아쓰기를 찾지 못했습니다."
                            delay(30_000)
                        }
                        continue
                    }
                    misses = 0; fails = 0
                }
                val eng = cur
                s.engine = eng.name
                val pipe = ParcelFileDescriptor.createPipe()
                val out = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
                val pumping = AtomicBoolean(true)
                // 녹음 스레드가 넣어 둔 소리를 인식기로 옮긴다. 녹음이 끝나면 남은 것을 다 보내고 닫아, 마지막 말까지 받아쓰게 한다.
                thread(name = "rec-feed") {
                    try {
                        while (pumping.get()) {
                            val b = feed.poll(200, TimeUnit.MILLISECONDS)
                            if (b != null) out.write(b) else if (!s.running) break
                        }
                    } catch (e: Exception) { /* 인식기가 먼저 닫았다 */ }
                    try { out.close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                val before = s.segs.size
                val code = try { eng.run(s, pipe[0]) } finally {
                    pumping.set(false)
                    try { pipe[0].close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                s.flushPartial()   // 문장이 확정되기 전에 인식이 끊겼으면 그때까지 들은 것을 남긴다
                if (!s.running) break
                val got = s.segs.size > before
                if (got) { fails = 0; s.note = "" } else if (code != 0) fails++
                if (code != 0) s.log("${eng.name}: ${s.note.ifEmpty { "오류 $code" }}")
                val blocked = code == GenAiException.ErrorCode.BACKGROUND_USE_BLOCKED || code == GenAiException.ErrorCode.NOT_AVAILABLE ||
                    code == GenAiException.ErrorCode.NOT_SUPPORTED || code == GenAiException.ErrorCode.PER_APP_BATTERY_USE_QUOTA_EXCEEDED ||
                    code == GenAiException.ErrorCode.FEATURE_NOT_FOUND || code == GenAiException.ErrorCode.AICORE_INCOMPATIBLE
                if (blocked || fails >= 3) {
                    eng.close(); cur = null
                    k = (k + 1) % 3
                }
                delay(minOf(300L shl minOf(fails, 4), 5000L))
            }
        } finally {
            cur?.close()
        }
    }

    override fun onDestroy() {
        alive = false
        main.removeCallbacks(expire)
        holdWake?.let { if (it.isHeld) it.release() }
        session?.running = false
        scope.cancel()
        super.onDestroy()
    }
}

/**
 * 작게 들어온 목소리를 키운다. 멀리 앉은 사람의 말도 받아쓰기가 알아듣고, 녹음을 들을 때도 잘 들리게 한다.
 * 소리녹음 앱(kr.soundrec.lite)의 Agc 와 같은 방식이다.
 * - 말소리 구간(바닥 잡음보다 10dB 이상 큰 소리)의 크기를 보고 목표 크기(-20dBFS)에 맞춰 천천히 키운다(초당 최대 +10dB, 최대 16배 = +24dB).
 * - 소리가 커지면 바로 줄인다. 너무 큰 소리는 절반까지 줄인다.
 * - 말 사이의 조용한 구간은 6dB 덜 키워 쉬익 하는 잡음이 커지지 않게 한다.
 * - 100ms 조각 안에서 배율을 부드럽게 바꾸고, 꼭대기가 -1dBFS 를 넘으면 부드럽게 눌러 찢어지는 소리를 막는다.
 */
class AutoGain(private val rate: Int = 16000) {
    private var gain = 1.0      // 말소리에 쓸 배율
    private var applied = 1.0   // 직전 조각 끝에서 실제로 쓴 배율(조각 사이 이음새를 부드럽게)
    private var primed = false
    private var floor = -1.0    // 바닥 잡음 크기. 조용한 조각에서 바로 내려가고 초당 2dB 씩만 올라간다

    private fun clamp(g: Double) = g.coerceIn(MIN, MAX)

    fun apply(buf: ByteArray, len: Int) {
        val n = len / 2
        val sub = maxOf(1, rate / 10)
        var off = 0
        while (off < n) {
            val end = minOf(n, off + sub)
            var sum = 0.0
            var peak = 0
            for (i in off until end) {
                val v = (buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xFF)
                sum += v.toDouble() * v
                val a = if (v < 0) -v else v
                if (a > peak) peak = a
            }
            val cnt = end - off
            val rms = Math.sqrt(sum / cnt)
            val sec = cnt / rate.toDouble()
            floor = if (floor < 0) minOf(rms, THR) else minOf(rms, floor * Math.pow(10.0, 2.0 * sec / 20))
            val loud = rms >= THR && rms >= maxOf(floor, 1.0) * 3.16
            if (loud) {
                val want = clamp(TARGET / maxOf(rms, 1.0))
                gain = if (!primed) { primed = true; want }
                else if (want < gain) maxOf(want, gain * 0.5)                           // 커지는 소리는 빨리 따라간다
                else minOf(want, gain * Math.pow(10.0, UP_DB_PER_SEC * sec / 20))       // 키우는 것은 천천히
            }
            var g = if (loud) gain else maxOf(1.0, gain * 0.5)
            if (peak > 0) g = minOf(g, LIMIT / peak)
            val from = applied
            for (i in off until end) {
                val v = (buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xFF)
                var x = v * (from + (g - from) * ((i - off + 1) / cnt.toDouble()))
                val a = Math.abs(x)
                if (a > LIMIT) { val room = 32767 - LIMIT; val y = LIMIT + room * Math.tanh((a - LIMIT) / room); x = if (x < 0) -y else y }
                val o = Math.round(x).toInt().coerceIn(-32768, 32767)
                buf[2 * i] = o.toByte(); buf[2 * i + 1] = (o shr 8).toByte()
            }
            applied = g
            off = end
        }
    }

    private companion object {
        const val TARGET = 32768 * 0.1      // -20dBFS
        const val MAX = 16.0                // +24dB
        const val MIN = 0.5                 // -6dB
        const val LIMIT = 32768 * 0.891     // -1dBFS
        const val UP_DB_PER_SEC = 10.0
        const val THR = 58.0                // -55dBFS. 이보다 작으면 말이 없는 것으로 본다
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
