package br.com.matopibalog.freight_call_ring

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Prontidão após ligar o aparelho: ao receber BOOT_COMPLETED/QUICKBOOT (e
 * MY_PACKAGE_REPLACED após atualização), o processo do app sobe uma vez e
 * sai do estado parado — é isso que permite ao FCM de alta prioridade
 * acordar o app encerrado para a chamada tocar, sem nenhum foreground
 * service permanente. A prontidão recorrente (re-registro de token +
 * conferência de oferta pendente) é do WorkManager periódico registrado
 * pelo app, que também sobrevive ao boot.
 *
 * Limite do Android: se o usuário forçar a parada (force-stop) nas
 * configurações, nenhum broadcast/push acorda o app até ele ser aberto
 * manualmente uma vez — nem este receiver.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val acao = intent?.action ?: return
        if (acao != Intent.ACTION_BOOT_COMPLETED &&
            acao != ACTION_QUICKBOOT_POWERON &&
            acao != Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            return
        }
        // Registro de diagnóstico (último boot visto) e nada mais: nenhum
        // serviço permanente, nenhuma tela. O processo já subiu ao receber
        // o broadcast, que é o efeito de prontidão desejado.
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putLong(PREF_ULTIMO_BOOT, System.currentTimeMillis())
                .apply()
        } catch (_: Exception) {
            /* diagnóstico é opcional */
        }
    }

    companion object {
        // HTC/alguns OEMs usam QUICKBOOT_POWERON em vez de BOOT_COMPLETED.
        const val ACTION_QUICKBOOT_POWERON = "android.intent.action.QUICKBOOT_POWERON"
        private const val PREFS = "matopibalog_toque"
        private const val PREF_ULTIMO_BOOT = "ultimo_boot_ms"
    }
}
