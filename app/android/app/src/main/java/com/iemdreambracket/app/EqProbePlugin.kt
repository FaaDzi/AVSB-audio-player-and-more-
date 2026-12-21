package com.iemdreambracket.app

// TEMP §128 R1.1: measures "EQ in other apps". Records ONLY this app's own playback (AudioPlaybackCapture matched to
// our UID; the mic is never opened) while a plain MediaPlayer plays a test file with SystemEq's exact effect on its
// session, the way another player would get it. Remove this file, its service, its manifest lines and its
// registration before 1.1.6 stable.

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.audiofx.DynamicsProcessing
import android.media.audiofx.Visualizer
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import androidx.activity.result.ActivityResult
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

object EqProbe {
    const val RATE = 48000
    const val MAX_MS = 10 * 60_000L
    @Volatile var projection: MediaProjection? = null
    @Volatile var onReady: ((String?) -> Unit)? = null
    @Volatile var stopAll: () -> Unit = {}
}

class EqProbeService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("eq-probe", "EQ measurement", NotificationManager.IMPORTANCE_LOW))
        val n: Notification = NotificationCompat.Builder(this, "eq-probe").setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("AVSB is measuring its EQ").setContentText("Recording AVSB's own sound only; stops by itself").setOngoing(true).build()
        ServiceCompat.startForeground(this, 4128, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
        val code = intent?.getIntExtra("code", 0) ?: 0
        @Suppress("DEPRECATION") val data: Intent? = intent?.getParcelableExtra("data")
        val ready = EqProbe.onReady
        EqProbe.onReady = null
        try {
            val p = getSystemService(MediaProjectionManager::class.java).getMediaProjection(code, data!!) ?: throw IllegalStateException("no projection")
            p.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() { EqProbe.stopAll() }
            }, Handler(Looper.getMainLooper()))
            EqProbe.projection = p
            // the safety stop: never left recording
            Handler(Looper.getMainLooper()).postDelayed({ EqProbe.stopAll() }, EqProbe.MAX_MS)
            ready?.invoke(null)
        } catch (e: Exception) {
            ready?.invoke(e.message ?: "no projection")
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        EqProbe.projection?.stop()
        EqProbe.projection = null
        super.onDestroy()
    }
}

@CapacitorPlugin(name = "EqProbe", permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "capture")])
class EqProbePlugin : Plugin() {
    private var rec: AudioRecord? = null
    private var recThread: Thread? = null
    private var recFile: File? = null
    @Volatile private var recording = false
    private var player: MediaPlayer? = null
    private var effect: DynamicsProcessing? = null
    private var meter: Meter? = null

    /** Level and spectrum of the phone's output mix (session 0: after every app's own effects), while a take plays. */
    private class Meter {
        val v = Visualizer(0)
        val n = Visualizer.getCaptureSizeRange()[1]
        val power = DoubleArray(n / 2)
        var frames = 0
        var rmsSum = 0.0
        var rmsCount = 0
        var peak = -9600
        private val h = Handler(Looper.getMainLooper())
        private val m = Visualizer.MeasurementPeakRms()
        private val poll = object : Runnable {
            override fun run() {
                if (v.getMeasurementPeakRms(m) == Visualizer.SUCCESS && m.mRms > -9000) {
                    rmsSum += Math.pow(10.0, m.mRms / 1000.0); rmsCount++
                    peak = maxOf(peak, m.mPeak)
                }
                h.postDelayed(this, 50)
            }
        }
        init {
            v.enabled = false
            v.captureSize = n
            v.scalingMode = Visualizer.SCALING_MODE_AS_PLAYED
            v.measurementMode = Visualizer.MEASUREMENT_MODE_PEAK_RMS
            v.setDataCaptureListener(object : Visualizer.OnDataCaptureListener {
                override fun onWaveFormDataCapture(vis: Visualizer?, w: ByteArray?, rate: Int) {}
                override fun onFftDataCapture(vis: Visualizer?, f: ByteArray?, rate: Int) {
                    if (f == null) return
                    for (k in 1 until n / 2) { val re = f[2 * k].toDouble(); val im = f[2 * k + 1].toDouble(); power[k] += re * re + im * im }
                    frames++
                }
            }, Visualizer.getMaxCaptureRate(), false, true)
            v.enabled = true
            h.postDelayed(poll, 300)
        }
        fun stop(): JSObject {
            h.removeCallbacks(poll)
            val rate = v.samplingRate / 1000
            try { v.enabled = false } catch (_: RuntimeException) {}
            v.release()
            val o = JSObject()
            // rms: power average of the 50 ms readings (mB/1000 = power exponent), in dB
            o.put("rmsDb", if (rmsCount > 0) 10 * Math.log10(rmsSum / rmsCount) else -96.0)
            o.put("peakDb", peak / 100.0)
            o.put("rate", rate)
            o.put("frames", frames)
            o.put("power", com.getcapacitor.JSArray(power.map { if (frames > 0) it / frames else 0.0 }))
            return o
        }
    }

    private fun dir() = File(context.getExternalFilesDir(null), "probe").apply { mkdirs() }

    override fun load() { EqProbe.stopAll = { finishAll() } }

    /** Asks for the two prompts (record audio, then the capture consent) and starts the capture service. */
    @PluginMethod
    fun prepare(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 29) return call.reject("Needs Android 10")
        if (getPermissionState("capture") != PermissionState.GRANTED) return requestPermissionForAlias("capture", call, "permDone")
        askProjection(call)
    }

    /** For meter runs: only the record-audio permission, no screen-capture consent. */
    @PluginMethod
    fun prepareMeter(call: PluginCall) {
        if (getPermissionState("capture") != PermissionState.GRANTED) return requestPermissionForAlias("capture", call, "permDone")
        call.resolve()
    }

    @PermissionCallback
    private fun permDone(call: PluginCall) {
        if (getPermissionState("capture") != PermissionState.GRANTED) return call.reject("Record audio permission refused")
        if (call.methodName == "prepareMeter") return call.resolve()
        askProjection(call)
    }

    private fun askProjection(call: PluginCall) {
        val mpm = context.getSystemService(MediaProjectionManager::class.java)
        startActivityForResult(call, mpm.createScreenCaptureIntent(), "projDone")
    }

    @ActivityCallback
    private fun projDone(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) return call.reject("Recording refused")
        EqProbe.onReady = { err -> if (err == null) call.resolve() else call.reject(err) }
        val i = Intent(context, EqProbeService::class.java).putExtra("code", result.resultCode).putExtra("data", result.data)
        ContextCompat.startForegroundService(context, i)
    }

    /** {name}: starts recording this app's own sound into files/probe/<name>.wav. */
    @PluginMethod
    fun record(call: PluginCall) {
        val p = EqProbe.projection ?: return call.reject("Not prepared")
        if (recording) return call.reject("Already recording")
        val name = (call.getString("name") ?: "take").replace(Regex("[^A-Za-z0-9_.-]"), "_")
        val cfg = AudioPlaybackCaptureConfiguration.Builder(p)
            .addMatchingUid(Process.myUid())
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .build()
        val fmt = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(EqProbe.RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
        val r = try {
            AudioRecord.Builder().setAudioFormat(fmt).setBufferSizeInBytes(EqProbe.RATE * 4).setAudioPlaybackCaptureConfig(cfg).build()
        } catch (e: SecurityException) {
            return call.reject("Capture refused: ${e.message}")
        }
        val f = File(dir(), "$name.wav")
        val out = FileOutputStream(f)
        out.write(ByteArray(44))
        rec = r
        recFile = f
        recording = true
        r.startRecording()
        recThread = Thread {
            val buf = ByteArray(8192)
            while (recording) {
                val n = r.read(buf, 0, buf.size)
                if (n > 0) out.write(buf, 0, n)
            }
            out.close()
        }.apply { start() }
        call.resolve(JSObject().put("path", f.absolutePath))
    }

    @PluginMethod
    fun stopRecord(call: PluginCall) {
        val f = stopRecording() ?: return call.reject("Not recording")
        call.resolve(JSObject().put("path", f.absolutePath).put("bytes", f.length()))
    }

    private fun stopRecording(): File? {
        val r = rec ?: return null
        recording = false
        recThread?.join(2000)
        try { r.stop() } catch (_: IllegalStateException) {}
        r.release()
        rec = null
        val f = recFile ?: return null
        writeHeader(f)
        return f
    }

    private fun writeHeader(f: File) {
        val data = (f.length() - 44).toInt()
        val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        h.put("RIFF".toByteArray()).putInt(36 + data).put("WAVE".toByteArray()).put("fmt ".toByteArray())
            .putInt(16).putShort(1).putShort(2).putInt(EqProbe.RATE).putInt(EqProbe.RATE * 4).putShort(4).putShort(16)
            .put("data".toByteArray()).putInt(data)
        RandomAccessFile(f, "rw").use { it.seek(0); it.write(h.array()) }
    }

    /** {path, eq: boolean, freqs, gains, preamp}: plays a file to its end like another app, with SystemEq's effect when eq. */
    @PluginMethod
    fun playFile(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("No file")
        val src = File(path)
        // only files in our own probe folder
        if (!src.canonicalPath.startsWith(dir().canonicalPath)) return call.reject("Not a probe file")
        call.setKeepAlive(true)
        Handler(Looper.getMainLooper()).post {
            try {
                val mp = MediaPlayer()
                mp.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                mp.setDataSource(src.absolutePath)
                mp.prepare()
                if (call.getBoolean("eq") == true) {
                    val f = call.getArray("freqs").toList<Number>().map { it.toFloat() }.toFloatArray()
                    val g = call.getArray("gains").toList<Number>().map { it.toFloat() }.toFloatArray()
                    effect = SystemEqState.build(mp.audioSessionId, f, g, (call.getDouble("preamp") ?: 0.0).toFloat())
                    if (effect == null) { mp.release(); call.reject("Effect refused"); call.release(bridge); return@post }
                }
                player = mp
                var done = false
                val end = {
                    if (!done) {
                        done = true
                        val r = meter?.stop() ?: JSObject()
                        meter = null
                        releasePlayer()
                        call.resolve(r)
                        call.release(bridge)
                    }
                }
                mp.setOnCompletionListener { end() }
                // {ms}: only the first part of a long song
                call.getInt("ms")?.let { ms -> Handler(Looper.getMainLooper()).postDelayed({ end() }, ms.toLong()) }
                if (call.getBoolean("meter") == true) {
                    if (getPermissionState("capture") != PermissionState.GRANTED) throw IllegalStateException("Record audio permission needed")
                    meter = Meter()
                }
                mp.start()
            } catch (e: Exception) {
                try { meter?.stop() } catch (_: RuntimeException) {}
                meter = null
                releasePlayer()
                call.reject(e.message ?: "play failed")
                call.release(bridge)
            }
        }
    }

    private fun releasePlayer() {
        try { effect?.release() } catch (_: RuntimeException) {}
        effect = null
        try { player?.release() } catch (_: RuntimeException) {}
        player = null
    }

    /** Stops everything: player, recording, the capture and its service. */
    @PluginMethod
    fun finish(call: PluginCall) {
        finishAll()
        call.resolve()
    }

    private fun finishAll() {
        Handler(Looper.getMainLooper()).post { try { meter?.stop() } catch (_: RuntimeException) {}; meter = null; releasePlayer() }
        stopRecording()
        EqProbe.projection?.stop()
        EqProbe.projection = null
        context.stopService(Intent(context, EqProbeService::class.java))
    }
}
