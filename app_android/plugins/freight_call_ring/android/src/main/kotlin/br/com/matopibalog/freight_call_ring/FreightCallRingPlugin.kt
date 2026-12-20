package br.com.matopibalog.freight_call_ring

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/**
 * Ponte Dart -> [FreightCallRingService].
 *
 * Por ser plugin declarado no pubspec, é registrado em TODOS os engines,
 * inclusive no isolate de background do FCM (app minimizado/terminado/
 * tela bloqueada) — é isso que permite iniciar o toque ao receber o push,
 * sem depender da MainActivity existir.
 *
 * Ao desanexar do engine NÃO para o serviço: o engine de background pode
 * morrer logo após exibir a chamada e o toque precisa continuar até
 * aceitar/recusar/expirar ou o teto de 2 minutos do próprio serviço.
 */
class FreightCallRingPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private var channel: MethodChannel? = null
    private var context: Context? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        channel = MethodChannel(binding.binaryMessenger, CHANNEL).also {
            it.setMethodCallHandler(this)
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        context = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val ctx = context
        if (ctx == null) {
            result.success(false)
            return
        }
        when (call.method) {
            "start" -> result.success(
                FreightCallRingService.start(
                    ctx,
                    call.argument<String>("titulo"),
                    call.argument<String>("mensagem"),
                    call.argument<String>("ofertaId"),
                    call.argument<Int>("timeoutSeconds")?.toLong(),
                )
            )
            "getVolume" -> result.success(FreightCallRingService.volume(ctx).toDouble())
            "setVolume" -> {
                FreightCallRingService.definirVolume(ctx, (call.argument<Double>("volume") ?: 0.8).toFloat())
                result.success(true)
            }
            "getToque" -> result.success(FreightCallRingService.toque(ctx))
            "setToque" -> {
                FreightCallRingService.definirToque(ctx, call.argument<String>("toque"))
                result.success(true)
            }
            "preview" -> result.success(
                FreightCallRingService.preview(ctx, call.argument<String>("toque"))
            )
            "stop" -> {
                FreightCallRingService.stop(ctx)
                result.success(true)
            }
            "isIgnoringBatteryOptimizations" ->
                result.success(isIgnoringBatteryOptimizations(ctx))
            "requestIgnoreBatteryOptimizations" ->
                result.success(requestIgnoreBatteryOptimizations(ctx))
            else -> result.notImplemented()
        }
    }

    /**
     * Isenção de otimização de bateria: sem ela, vários OEMs atrasam ou
     * matam o push/serviço com o app fechado e a chamada não toca. Antes
     * do Android 6 não existe otimização — conta como isento.
     */
    private fun isIgnoringBatteryOptimizations(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val pm = ctx.getSystemService(PowerManager::class.java) ?: return false
        return pm.isIgnoringBatteryOptimizations(ctx.packageName)
    }

    /** Abre a tela do sistema para o motorista conceder a isenção. */
    private fun requestIgnoreBatteryOptimizations(ctx: Context): Boolean {
        if (isIgnoringBatteryOptimizations(ctx)) return true
        val direto = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${ctx.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            ctx.startActivity(direto)
            true
        } catch (_: Exception) {
            try {
                ctx.startActivity(
                    Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    companion object {
        private const val CHANNEL = "br.com.matopibalog/freight_call_ring"
    }
}
