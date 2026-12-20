package br.com.matopibalog.freight_call_ring

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * Toque contínuo da chamada de frete estilo Uber.
 *
 * Por que um foreground service: o FLAG_INSISTENT da notificação é ignorado
 * por vários aparelhos/OEMs (o ringtone toca uma vez só) e repostar a mesma
 * notificação ongoing não re-alerta — foi o comportamento visto em aparelho
 * real (notificação chegava e persistia, mas só tocava na chegada). Quem
 * garante o loop é este serviço: campainha sintetizada em loop no stream de
 * ringtone + vibração repetida, enquanto houver oferta pendente.
 *
 * Contrato:
 * - start idempotente: repetir para a mesma oferta não empilha, não
 *   reinicia o som e não estende o teto; oferta nova renova o teto sem
 *   reiniciar o som. Uma única instância (serviço) sempre.
 * - teto de segurança de 2 minutos no próprio serviço: para sozinho mesmo
 *   se o Dart morrer (isolate de background, app removido da memória).
 * - stop idempotente via [stop] (aceitar/recusar/expirar/cancelar/
 *   preencher/sem pendências, decididos no Dart pela pendência real).
 * - respeita o modo do aparelho: silencioso/vibrar = sem som, só vibração;
 *   volume configurável pelo motorista no perfil (padrão 80%).
 * - START_NOT_STICKY: se o sistema matar, não ressuscita tocando por uma
 *   oferta provavelmente expirada.
 *
 * A notificação do serviço é silenciosa e de baixa importância (só o
 * indicador obrigatório do foreground service); quem acorda a tela é a
 * notificação de chamada com fullScreenIntent postada pelo Dart.
 */
class FreightCallRingService : Service() {

    private val handler = Handler(Looper.getMainLooper())
    private var audioTrack: AudioTrack? = null
    private var preview = false
    private var vibrator: Vibrator? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var tocando = false
    private var ofertaAtual: String? = null
    private var ultimoTitulo: String? = null
    private var ultimaMensagem: String? = null
    private var prazoMs = 0L

    private val pararPorTimeout = Runnable {
        pararTudo()
        stopSelf()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Start repetido sem texto (polling) mantém o texto da chamada.
        val titulo = intent?.getStringExtra(EXTRA_TITULO)
            ?.takeIf { it.isNotBlank() } ?: ultimoTitulo ?: "Nova chamada de frete"
        val mensagem = intent?.getStringExtra(EXTRA_MENSAGEM)
            ?.takeIf { it.isNotBlank() }
            ?: ultimaMensagem ?: "Toque para ver e aceitar a chamada."
        ultimoTitulo = titulo
        ultimaMensagem = mensagem
        val ofertaId = intent?.getStringExtra(EXTRA_OFERTA_ID)
            ?.takeIf { it.isNotBlank() }
        // Prazo da oferta quando conhecido, sempre limitado ao teto de 2 min.
        val timeoutMs = intent?.getLongExtra(EXTRA_TIMEOUT_MS, TIMEOUT_MS)
            ?.coerceIn(5_000L, TIMEOUT_MS) ?: TIMEOUT_MS

        // Obrigação do startForegroundService: promover a foreground já,
        // antes de qualquer outra coisa (inclusive num start redundante).
        promoverForeground(titulo, mensagem)

        if (!tocando) {
            tocando = true
            ofertaAtual = ofertaId
            preview = intent?.getBooleanExtra(EXTRA_PREVIEW, false) == true
            iniciarToque(timeoutMs)
            agendarTimeout(timeoutMs)
        } else if (ofertaId != null && ofertaId != ofertaAtual) {
            // Oferta nova enquanto outra tocava: mantém o som, renova o teto.
            ofertaAtual = ofertaId
            agendarTimeout(timeoutMs)
        } else if (intent?.hasExtra(EXTRA_TIMEOUT_MS) == true) {
            // Mesma oferta com prazo conhecido: só encurta, nunca estende.
            val novoPrazo = SystemClock.elapsedRealtime() + timeoutMs
            if (novoPrazo < prazoMs) {
                prazoMs = novoPrazo
                agendarTimeout(null)
            }
        }
        // Start repetido da mesma oferta (polling de pendência): nada a fazer.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        pararTudo()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        super.onDestroy()
    }

    private fun agendarTimeout(timeoutMs: Long?) {
        if (timeoutMs != null) {
            prazoMs = SystemClock.elapsedRealtime() + timeoutMs
        }
        handler.removeCallbacks(pararPorTimeout)
        val restante = (prazoMs - SystemClock.elapsedRealtime()).coerceAtLeast(0L)
        handler.postDelayed(pararPorTimeout, restante)
    }

    private fun iniciarToque(timeoutMs: Long) {
        // CPU acordada só durante o toque (teto no próprio wakelock também),
        // para o loop/vibração/timeout valerem com a tela apagada.
        try {
            val pm = getSystemService(PowerManager::class.java)
            wakeLock = pm?.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "matopibalog:chamada_frete",
            )?.apply {
                setReferenceCounted(false)
                acquire(timeoutMs + 10_000L)
            }
        } catch (_: Exception) {
            /* sem wakelock o foreground service ainda mantém o processo */
        }

        val audioManager = getSystemService(AudioManager::class.java)
        val modoSilencioso =
            audioManager?.ringerMode == AudioManager.RINGER_MODE_SILENT ||
                audioManager?.ringerMode == AudioManager.RINGER_MODE_VIBRATE
        if (!modoSilencioso) {
            pedirFocoDeAudio(audioManager)
            tocarCampainhaEmLoop()
        }
        if (!preview) vibrarEmLoop()
    }

    /**
     * Campainha própria estilo chamada Uber: dois sinos sintetizados
     * (880 Hz + harmônicos, depois 659 Hz) com decaimento, pausa curta e
     * loop. Gerada em código (PCM), sem arquivo de áudio nem copyright —
     * substitui o ringtone telefônico do sistema. Volume = preferência
     * do motorista (0–1) sobre o stream de ringtone.
     */
    private fun tocarCampainhaEmLoop() {
        try {
            val sampleRate = 44100
            val pcm = gerarCampainha(sampleRate)
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(sampleRate)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(pcm.size * 2)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            track.write(pcm, 0, pcm.size)
            track.setLoopPoints(0, pcm.size, -1)
            val vol = volume(this)
            track.setVolume(vol)
            audioTrack = track
            track.play()
        } catch (_: Exception) {
            try { audioTrack?.release() } catch (_: Exception) {}
            audioTrack = null
        }
    }

    private fun gerarCampainha(sampleRate: Int): ShortArray {
        // 2,4 s: sino agudo, sino grave, pausa — chama atenção sem ser telefone.
        val duracao = (sampleRate * 2.4).toInt()
        val pcm = ShortArray(duracao)
        fun sino(inicioSeg: Double, freq: Double) {
            val inicio = (inicioSeg * sampleRate).toInt()
            val amostras = (0.9 * sampleRate).toInt()
            for (i in 0 until amostras) {
                val idx = inicio + i
                if (idx >= duracao) break
                val t = i.toDouble() / sampleRate
                val envelope = kotlin.math.exp(-3.5 * t)
                val onda = kotlin.math.sin(2 * Math.PI * freq * t) * 0.7 +
                    kotlin.math.sin(2 * Math.PI * freq * 2 * t) * 0.2 +
                    kotlin.math.sin(2 * Math.PI * freq * 3 * t) * 0.1
                val valor = (pcm[idx] + onda * envelope * Short.MAX_VALUE * 0.9)
                pcm[idx] = valor.coerceIn(-32768.0, 32767.0).toInt().toShort()
            }
        }
        sino(0.0, 880.0)
        sino(0.55, 659.25)
        sino(1.15, 880.0)
        return pcm
    }

    private fun vibrarEmLoop() {
        try {
            vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                getSystemService(VibratorManager::class.java)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            val v = vibrator ?: return
            if (!v.hasVibrator()) return
            val padrao = longArrayOf(0, 600, 400, 600, 400)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(
                    VibrationEffect.createWaveform(padrao, 0),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .build(),
                )
            } else {
                @Suppress("DEPRECATION")
                v.vibrate(padrao, 0)
            }
        } catch (_: Exception) {
            /* vibração é complementar; o som é o principal */
        }
    }

    private fun pedirFocoDeAudio(audioManager: AudioManager?) {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val request = AudioFocusRequest.Builder(
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                )
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    .build()
                audioFocusRequest = request
                am.requestAudioFocus(request)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(
                    null,
                    AudioManager.STREAM_RING,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT,
                )
            }
        } catch (_: Exception) {
            /* sem foco ainda tocamos: é uma chamada aguardando resposta */
        }
    }

    /** Para som/vibração/wakelock/foco. Idempotente; não encerra o serviço. */
    private fun pararTudo() {
        handler.removeCallbacks(pararPorTimeout)
        tocando = false
        ofertaAtual = null
        ultimoTitulo = null
        ultimaMensagem = null
        try { audioTrack?.pause(); audioTrack?.flush() } catch (_: Exception) {}
        try { audioTrack?.stop() } catch (_: Exception) {}
        try { audioTrack?.release() } catch (_: Exception) {}
        audioTrack = null
        preview = false
        try {
            vibrator?.cancel()
        } catch (_: Exception) {
        }
        vibrator = null
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
        try {
            val am = getSystemService(AudioManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { am?.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                am?.abandonAudioFocus(null)
            }
        } catch (_: Exception) {
        }
        audioFocusRequest = null
    }

    private fun promoverForeground(titulo: String, mensagem: String) {
        criarCanal()
        val notificacao = montarNotificacao(titulo, mensagem)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notificacao,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                )
            } else {
                startForeground(NOTIFICATION_ID, notificacao)
            }
        } catch (_: Exception) {
            // Sem foreground o sistema pode matar o serviço; ainda assim o
            // timeout interno limita o toque. Não derrubar o processo.
            try {
                getSystemService(NotificationManager::class.java)
                    ?.notify(NOTIFICATION_ID, notificacao)
            } catch (_: Exception) {
            }
        }
    }

    private fun criarCanal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val canal = NotificationChannel(
            CHANNEL_ID,
            "Chamada de frete tocando",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Indicador enquanto a chamada de frete está tocando."
            setSound(null, null)
            enableVibration(false)
        }
        nm.createNotificationChannel(canal)
    }

    private fun montarNotificacao(titulo: String, mensagem: String): Notification {
        val abrirApp = packageManager.getLaunchIntentForPackage(packageName)
            ?.apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
        val pendingIntent = abrirApp?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(titulo)
            .setContentText(mensagem)
            .setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(pendingIntent)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "matopibalog_chamada_toque"
        private const val NOTIFICATION_ID = 777002
        private const val TIMEOUT_MS = 2 * 60 * 1000L
        private const val EXTRA_TITULO = "titulo"
        private const val EXTRA_MENSAGEM = "mensagem"
        private const val EXTRA_OFERTA_ID = "ofertaId"
        private const val EXTRA_TIMEOUT_MS = "timeoutMs"
        private const val EXTRA_PREVIEW = "preview"
        private const val PREFS = "matopibalog_toque"
        private const val PREF_VOLUME = "volume"

        fun volume(context: Context): Float =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getFloat(PREF_VOLUME, 0.8f).coerceIn(0f, 1f)

        fun definirVolume(context: Context, volume: Float) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putFloat(PREF_VOLUME, volume.coerceIn(0f, 1f)).apply()
        }

        /** Prévia de ~4 s da campainha no volume salvo, sem vibração. */
        fun preview(context: Context): Boolean {
            val intent = Intent(context, FreightCallRingService::class.java).apply {
                putExtra(EXTRA_TITULO, "Testando toque da chamada")
                putExtra(EXTRA_MENSAGEM, "É assim que a chamada de frete vai tocar.")
                putExtra(EXTRA_PREVIEW, true)
                putExtra(EXTRA_TIMEOUT_MS, 4_000L)
            }
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else context.startService(intent)
                true
            } catch (_: Exception) { false }
        }

        /**
         * Inicia o toque. Retorna false se o sistema recusar o foreground
         * service (ex.: início em background sem isenção) para o chamador
         * usar o fallback da notificação com som. O push de chamada é
         * data-only de alta prioridade, o que isenta o início em background
         * no Android 12+; com o app aberto/minimizado também é permitido.
         */
        fun start(
            context: Context,
            titulo: String?,
            mensagem: String?,
            ofertaId: String?,
            timeoutSeconds: Long? = null,
        ): Boolean {
            val intent = Intent(context, FreightCallRingService::class.java).apply {
                putExtra(EXTRA_TITULO, titulo)
                putExtra(EXTRA_MENSAGEM, mensagem)
                putExtra(EXTRA_OFERTA_ID, ofertaId)
                if (timeoutSeconds != null) {
                    putExtra(EXTRA_TIMEOUT_MS, timeoutSeconds * 1000L)
                }
            }
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        /** Para o toque e encerra o serviço. Idempotente. */
        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, FreightCallRingService::class.java))
            } catch (_: Exception) {
                /* já parado */
            }
        }
    }
}
