package com.sparkhub.cloudnote

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import com.google.mlkit.genai.common.GenAiException
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 녹음 파일(m4a·aac)을 풀어 16비트 PCM 으로 내준다. 파일은 읽기만 한다. */
class PcmReader(file: File) {
    private val ex = MediaExtractor()
    private val codec: MediaCodec
    private val info = MediaCodec.BufferInfo()
    private var inEnd = false
    private var channels = 1
    val rate: Int
    val durMs: Long
    @Volatile var posMs = 0L
        private set
    @Volatile var eof = false
        private set

    init {
        ex.setDataSource(file.path)
        var track = -1
        for (i in 0 until ex.trackCount) if (ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME).orEmpty().startsWith("audio/")) { track = i; break }
        if (track < 0) throw IllegalStateException("녹음 파일에 소리가 없습니다.")
        val f = ex.getTrackFormat(track)
        ex.selectTrack(track)
        rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        durMs = if (f.containsKey(MediaFormat.KEY_DURATION)) f.getLong(MediaFormat.KEY_DURATION) / 1000 else 0
        codec = MediaCodec.createDecoderByType(f.getString(MediaFormat.KEY_MIME)!!)
        codec.configure(f, null, null, 0)
        codec.start()
    }

    fun seek(ms: Long) {
        ex.seekTo(ms * 1000, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        codec.flush()
        inEnd = false; eof = false; posMs = maxOf(0, ex.sampleTime / 1000)
    }

    /** 다음 소리 조각(모노). 끝이면 null. */
    fun read(): ByteArray? {
        while (!eof) {
            if (!inEnd) {
                val i = codec.dequeueInputBuffer(10_000)
                if (i >= 0) {
                    val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                    if (n < 0) { codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEnd = true }
                    else { codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0); ex.advance() }
                }
            }
            val o = codec.dequeueOutputBuffer(info, 10_000)
            if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT); continue }
            if (o < 0) continue
            var out: ByteArray? = null
            if (info.size > 0) {
                val b = codec.getOutputBuffer(o)!!
                b.position(info.offset); b.limit(info.offset + info.size)
                val raw = ByteArray(info.size); b.get(raw)
                out = if (channels <= 1) raw else ByteArray(raw.size / channels / 2 * 2).also { m ->   // 여러 채널이면 첫 채널만 쓴다
                    for (k in 0 until m.size / 2) { m[2 * k] = raw[2 * k * channels]; m[2 * k + 1] = raw[2 * k * channels + 1] }
                }
                posMs = info.presentationTimeUs / 1000 + out.size / 2 * 1000L / rate
            }
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) eof = true
            codec.releaseOutputBuffer(o, false)
            if (out != null) return out
        }
        return null
    }

    fun close() {
        try { codec.stop() } catch (e: Exception) { /* 이미 멈춤 */ }
        try { codec.release() } catch (e: Exception) { /* 이미 없음 */ }
        try { ex.release() } catch (e: Exception) { /* 이미 없음 */ }
    }
}

/**
 * 이미 저장된 녹음을 폰 안의 받아쓰기 엔진에 다시 들려주어 글로 옮긴다. 소리는 폰 밖으로 나가지 않고, 원본 파일은 바꾸지 않는다.
 * 녹음할 때와 같은 엔진 순서(구글 고급 → 구글 기본 → Android 기기 내 인식기)를 쓴다.
 * 인식기가 실제 말하는 속도에 맞춰져 있어 소리를 SPEED 배속으로만 넣는다. 앱이 화면에 떠 있는 동안 돈다.
 */
class TranscribeJob(private val ctx: Context, id: String, private val file: File, lang: String) {
    val s = RecSession(id, "", "", lang, file.parentFile!!, sidecar = false)
    @Volatile var running = true
    @Volatile var finished = false   // 파일 끝까지 다 들려주었다
    @Volatile var durMs = 0L
    @Volatile private var reader: PcmReader? = null
    private var job: Job? = null

    fun pos() = reader?.posMs ?: 0L

    fun start() {
        job = CoroutineScope(Dispatchers.Default).launch {
            val wake = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cloudnote:transcribe")
            wake.acquire(6 * 3600_000L)
            try { loop() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) {
                s.note = "다시 받아쓰지 못했습니다: " + (e.message ?: e.javaClass.simpleName); s.log(s.note)
            } finally {
                s.flushPartial()
                reader?.close()
                running = false; s.running = false
                if (wake.isHeld) wake.release()
            }
        }
    }

    fun cancel() { s.running = false; job?.cancel() }

    private suspend fun open(k: Int): Stt? = when (k) {
        0 -> MlKitStt.open(s, true)
        1 -> MlKitStt.open(s, false)
        else -> PlatformStt.open(s, ctx)
    }

    private suspend fun loop() {
        val r = PcmReader(file)
        reader = r
        durMs = r.durMs
        if (r.rate != 16000) throw IllegalStateException("이 녹음은 받아쓸 수 없는 형식입니다(${r.rate}Hz).")
        s.clock = { r.posMs }
        val gain = AutoGain()
        var speed = SPEED
        var k = 0
        var cur: Stt? = null
        var misses = 0
        var stuck = 0   // 소리를 거의 넘기지 못하고 끝난 횟수(연속)
        try {
            while (s.running && !r.eof) {
                if (cur == null) {
                    cur = open(k)
                    if (cur == null) {
                        k = (k + 1) % 3
                        if (++misses >= 3) throw IllegalStateException(s.note.ifEmpty { "이 폰에서 쓸 수 있는 받아쓰기를 찾지 못했습니다." })
                        continue
                    }
                    misses = 0
                }
                val eng = cur
                s.engine = eng.name
                val pipe = ParcelFileDescriptor.createPipe()
                val out = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
                val pumping = AtomicBoolean(true)
                val from = r.posMs
                val t0 = System.nanoTime()
                thread(name = "retranscribe-feed") {
                    try {
                        while (pumping.get() && s.running) {
                            val b = r.read() ?: break
                            gain.apply(b, b.size)
                            out.write(b)
                            // 넣은 소리 길이가 흐른 시간 × 배속을 앞지르면 쉰다
                            val ahead = (r.posMs - from) - ((System.nanoTime() - t0) / 1_000_000 * speed).toLong()
                            if (ahead > 0) Thread.sleep(minOf(ahead, 500L))
                        }
                    } catch (e: Exception) { /* 인식기가 먼저 닫았다 */ }
                    try { out.close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                val before = s.segs.size
                val code = try { eng.run(s, pipe[0]) } finally {
                    pumping.set(false)
                    try { pipe[0].close() } catch (e: Exception) { /* 이미 닫힘 */ }
                }
                s.flushPartial()
                if (!s.running) break
                val moved = r.posMs - from
                val got = s.segs.size > before
                if (code != 0) s.log("${eng.name}: ${s.note.ifEmpty { "오류 $code" }}")
                if (got) s.note = ""
                if (r.eof) break
                // 인식기가 도중에 끝났다. 파이프에 남아 있던 소리는 버려졌으니 조금 되감아 이어 간다.
                r.seek(maxOf(from, r.posMs - 1500))
                if (code == GenAiException.ErrorCode.AUDIO_BUFFER_OVERFLOW && speed > 1.0) { speed = 1.0; s.log("소리를 실제 속도로 넣습니다."); continue }
                stuck = if (moved < 3000 && !got) stuck + 1 else 0
                if (stuck >= 9) throw IllegalStateException(s.note.ifEmpty { "받아쓰기 엔진이 소리를 받지 않습니다." })
                if (code != 0 && !got || stuck > 0 && stuck % 3 == 0) { eng.close(); cur = null; k = (k + 1) % 3 }
                delay(300)
            }
            finished = r.eof
        } finally {
            cur?.close()
        }
    }

    companion object { const val SPEED = 2.0 }
}

object Transcriber {
    @Volatile var job: TranscribeJob? = null

    fun start(ctx: Context, id: String, file: File, lang: String) {
        job?.cancel()
        job = TranscribeJob(ctx.applicationContext, id, file, lang).also { it.start() }
    }

    fun cancel() { job?.cancel() }
}
