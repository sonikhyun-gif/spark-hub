package com.sparkhub.cloudnote

import android.Manifest
import android.content.Intent
import android.view.WindowManager
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import android.util.Base64
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * 녹음과 받아쓰기. 실제 일은 RecorderService 가 하고, 화면은 poll 로 상태와 새로 받아쓴 문장을 읽어 간다.
 * 끝난 녹음의 문장은 곁 파일(<id>.jsonl)에 남아 있다가, 화면이 노트에 옮겨 적고 ack 하면 지운다.
 */
@CapacitorPlugin(
    name = "Recorder",
    permissions = [
        Permission(alias = "mic", strings = [Manifest.permission.RECORD_AUDIO]),
        Permission(alias = "notify", strings = ["android.permission.POST_NOTIFICATIONS"]),
    ],
)
class RecorderPlugin : Plugin() {
    private val pool = Executors.newSingleThreadExecutor()

    private fun keepScreen(on: Boolean) {
        activity?.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** { id, noteId, subId, lang } 녹음을 시작한다. 마이크 권한이 없으면 먼저 묻는다. */
    @PluginMethod
    fun start(call: PluginCall) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAliases(arrayOf("mic", "notify"), call, "permDone")
            return
        }
        go(call)
    }

    @PermissionCallback
    private fun permDone(call: PluginCall) {
        if (getPermissionState("mic") == PermissionState.GRANTED) go(call)
        else call.reject("마이크 권한이 없어 녹음할 수 없습니다. 휴대폰 설정의 앱 권한에서 마이크를 허용해 주세요.")
    }

    private fun go(call: PluginCall) {
        if (RecorderService.session?.running == true) { call.reject("이미 녹음 중입니다."); return }
        val id = call.getString("id") ?: run { call.reject("id 가 없습니다."); return }
        val i = Intent(context, RecorderService::class.java).setAction(RecorderService.ACTION_START)
            .putExtra("id", id).putExtra("noteId", call.getString("noteId", ""))
            .putExtra("subId", call.getString("subId", "")).putExtra("lang", call.getString("lang", "ko-KR"))
        try {
            ContextCompat.startForegroundService(context, i)
        } catch (e: Exception) {
            call.reject("녹음을 시작하지 못했습니다: " + (e.message ?: e.javaClass.simpleName)); return
        }
        keepScreen(true)   // 받아쓰기는 앱이 화면에 있을 때 가장 잘 된다. 녹음하는 동안에는 화면이 저절로 꺼지지 않게 한다.
        call.resolve()
    }

    /** { from } -> { running, id, noteId, subId, ms, silenced, engine, note, error, partial, segs:[{t,x}] } (segs 는 from 번째부터) */
    @PluginMethod
    fun poll(call: PluginCall) {
        val s = RecorderService.session
        val o = JSObject()
        if (s == null || !s.running) {
            keepScreen(false)
            call.resolve(o.put("running", false).put("error", s?.error ?: ""))
            return
        }
        val from = call.getInt("from", 0) ?: 0
        val all = s.segs.toList()
        val arr = JSArray()
        for (k in from until all.size) arr.put(JSObject().put("t", all[k].t).put("x", all[k].x))
        call.resolve(o.put("running", true).put("id", s.id).put("noteId", s.noteId).put("subId", s.subId)
            .put("ms", s.elapsed()).put("silenced", s.silenced).put("engine", s.engine).put("note", s.note)
            .put("error", s.error).put("partial", s.partial).put("segs", arr).put("trace", s.trace.joinToString("\n")))
    }

    /** 녹음을 끝낸다. 마지막 말까지 글자로 옮기고 파일을 닫은 뒤 돌아온다. 결과는 pending 으로 받는다. */
    @PluginMethod
    fun stop(call: PluginCall) {
        val s = RecorderService.session
        if (s == null) { call.resolve(); return }
        context.startService(Intent(context, RecorderService::class.java).setAction(RecorderService.ACTION_STOP))
        pool.execute {
            s.done.await(15, TimeUnit.SECONDS)
            keepScreen(false)
            call.resolve()
        }
    }

    /** 끝났지만 아직 노트에 옮겨 적지 않은 녹음들. -> { list:[{ id, noteId, subId, at, ms, segs:[{t,x}] }] } */
    @PluginMethod
    fun pending(call: PluginCall) {
        pool.execute {
            val live = RecorderService.session?.takeIf { it.running }?.id
            val list = JSArray()
            for (f in RecorderService.dir(context).listFiles { x -> x.name.endsWith(".jsonl") }.orEmpty().sortedBy { it.name }) {
                val id = f.name.removeSuffix(".jsonl")
                if (id == live) continue
                val o = JSObject().put("id", id)
                val segs = JSArray()
                var ms = 0L
                try {
                    f.forEachLine { line ->
                        val j = try { JSONObject(line) } catch (e: Exception) { return@forEachLine }   // 쓰다가 끊긴 마지막 줄
                        when {
                            j.has("noteId") -> o.put("noteId", j.optString("noteId")).put("subId", j.optString("subId")).put("at", j.optLong("at"))
                            j.has("x") -> { segs.put(JSObject().put("t", j.optLong("t")).put("x", j.optString("x"))); ms = maxOf(ms, j.optLong("t")) }
                            j.has("end") -> { ms = maxOf(ms, j.optLong("end")); o.put("engine", j.optString("engine")).put("note", j.optString("note")).put("trace", j.optString("trace")) }
                        }
                    }
                } catch (e: Exception) { /* 읽을 수 있는 데까지만 */ }
                list.put(o.put("ms", ms).put("segs", segs))
            }
            call.resolve(JSObject().put("list", list))
        }
    }

    /** { id } 노트에 옮겨 적은 녹음의 곁 파일을 지운다. 소리 파일은 남는다. */
    @PluginMethod
    fun ack(call: PluginCall) {
        val id = call.getString("id", "") ?: ""
        if (id.matches(Regex("[a-z0-9]+"))) File(RecorderService.dir(context), "$id.jsonl").delete()
        call.resolve()
    }

    private fun audio(call: PluginCall): File? {
        val id = call.getString("id", "") ?: ""
        return if (id.matches(Regex("[a-z0-9]+"))) RecorderService.audioFile(context, id) else null
    }

    /** { id } -> { exists, path, size } 이 기기에 있는 녹음 파일 */
    @PluginMethod
    fun file(call: PluginCall) {
        val f = audio(call)
        call.resolve(JSObject().put("exists", f != null).put("path", f?.path ?: "").put("size", f?.length() ?: 0))
    }

    /** { lang } -> { text } 이 폰에서 어떤 받아쓰기를 쓸 수 있는지 살핀 결과. 받을 모델이 있으면 받기를 걸어 둔다. */
    @PluginMethod
    fun check(call: PluginCall) {
        CoroutineScope(Dispatchers.Default).launch {
            val text = try { sttCheck(context, call.getString("lang", "ko-KR") ?: "ko-KR") } catch (e: Throwable) { "점검 실패: " + (e.message ?: e.javaClass.simpleName) }
            call.resolve(JSObject().put("text", text + "\n마이크 권한: " + getPermissionState("mic")))
        }
    }

    private fun holdService(action: String) {
        val i = Intent(context, RecorderService::class.java).setAction(action)
        try {
            if (RecorderService.alive) context.startService(i)
            else if (action == RecorderService.ACTION_HOLD) ContextCompat.startForegroundService(context, i)
        } catch (e: Exception) { /* 백그라운드에서는 시작이 막힐 수 있다. 다음에 앱을 켤 때 이어 올린다 */ }
    }

    /** 화면을 떠나는 순간: 클라우드에 올리기를 마칠 때까지 앱이 멈추지 않게 붙든다. 화면 쪽이 release 로 푼다. */
    override fun handleOnPause() {
        super.handleOnPause()
        if (holdOnPause) holdService(RecorderService.ACTION_HOLD)
    }

    @Volatile private var holdOnPause = false

    /** { on } 클라우드가 연결돼 있을 때만 화면을 떠날 때 붙들게 한다. */
    @PluginMethod
    fun autoHold(call: PluginCall) { holdOnPause = call.getBoolean("on", false) ?: false; call.resolve() }

    @PluginMethod
    fun hold(call: PluginCall) { holdService(RecorderService.ACTION_HOLD); call.resolve() }

    @PluginMethod
    fun release(call: PluginCall) { holdService(RecorderService.ACTION_RELEASE); call.resolve() }

    /** { id, lang } 저장된 녹음 파일을 폰 안에서 다시 받아쓰기 시작한다. 원본 파일은 읽기만 한다. */
    @PluginMethod
    fun transcribe(call: PluginCall) {
        val f = audio(call) ?: return
        if (RecorderService.session?.running == true) { call.reject("녹음 중에는 다시 받아쓸 수 없습니다. 녹음을 끝낸 뒤 해 주세요."); return }
        Transcriber.start(context, call.getString("id") ?: "", f, call.getString("lang", "ko-KR") ?: "ko-KR")
        keepScreen(true)
        call.resolve()
    }

    /** { from } -> { id, running, done, pos, dur, engine, note, trace, partial, segs } 다시 받아쓰기의 진행 상태 */
    @PluginMethod
    fun tpoll(call: PluginCall) {
        val j = Transcriber.job
        if (j == null) { call.resolve(JSObject().put("running", false)); return }
        val from = call.getInt("from", 0) ?: 0
        val arr = JSONArray()
        val all = j.s.segs
        for (i in from until all.size) arr.put(JSONObject().put("t", all[i].t).put("x", all[i].x))
        if (!j.running) keepScreen(false)
        call.resolve(JSObject().put("id", j.s.id).put("running", j.running).put("done", j.finished).put("pos", j.pos()).put("dur", j.durMs)
            .put("engine", j.s.engine).put("note", j.s.note).put("trace", j.s.trace.joinToString("\n")).put("partial", j.s.partial).put("segs", arr))
    }

    @PluginMethod
    fun tcancel(call: PluginCall) {
        Transcriber.cancel()
        keepScreen(false)
        call.resolve()
    }

    /** { id, offset, len } -> { b64 } 녹음 파일의 한 부분. 클라우드에 조각으로 올릴 때 쓴다. */
    @PluginMethod
    fun read(call: PluginCall) {
        val f = audio(call) ?: run { call.reject("이 기기에 녹음 파일이 없습니다."); return }
        val off = (call.getDouble("offset", 0.0) ?: 0.0).toLong()
        val len = minOf(call.getInt("len", 0) ?: 0, 4 * 1024 * 1024)
        pool.execute {
            try {
                val buf = ByteArray(len)
                var n = 0
                RandomAccessFile(f, "r").use { r ->
                    r.seek(off)
                    while (n < len) { val k = r.read(buf, n, len - n); if (k < 0) break; n += k }
                }
                call.resolve(JSObject().put("b64", Base64.encodeToString(buf, 0, n, Base64.NO_WRAP)))
            } catch (e: Exception) {
                call.reject("녹음 파일을 읽지 못했습니다: " + (e.message ?: e.javaClass.simpleName))
            }
        }
    }

    /** { id, title } 녹음 파일을 다른 앱으로 보낸다(내 파일에 저장, 메신저 등). */
    @PluginMethod
    fun share(call: PluginCall) {
        val f = audio(call) ?: run { call.reject("이 기기에 녹음 파일이 없습니다."); return }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", f)
        val send = Intent(Intent.ACTION_SEND).setType(if (f.name.endsWith(".m4a")) "audio/mp4" else "audio/aac")
            .putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_SUBJECT, call.getString("title", "녹음"))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(Intent.createChooser(send, "녹음 파일 보내기"))
        call.resolve()
    }

    /** { id } 녹음 파일을 지운다. */
    @PluginMethod
    fun remove(call: PluginCall) {
        audio(call)?.delete()
        call.resolve()
    }
}
