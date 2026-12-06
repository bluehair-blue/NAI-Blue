package blue.bluehair.naiblue.transfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.work.ForegroundInfo
import kotlin.math.roundToInt

/**
 * Notifications link both schedulers to user-visible pause/cancel controls and
 * display counters only; opaque references and content never enter UI extras.
 */
object TransferNotifications {
    const val ACTION_PAUSE = "blue.bluehair.naiblue.transfer.PAUSE"
    const val ACTION_RESUME = "blue.bluehair.naiblue.transfer.RESUME"
    const val ACTION_RETRY = "blue.bluehair.naiblue.transfer.RETRY"
    const val ACTION_CANCEL = "blue.bluehair.naiblue.transfer.CANCEL"
    const val EXTRA_TRANSFER_ID = "transfer_id"
    private const val CHANNEL_ID = "nai_blue_large_transfers"
    private const val GENERATION_CHANNEL_ID = "nai_blue_generation_status"
    private const val GENERATION_ALERT_ID = 0x5200_1301

    fun notification(context: Context, status: TransferStatus): Notification {
        ensureChannel(context)
        val progress = if (status.sizeBytes == 0L) 0 else
            ((status.checkpointBytes.toDouble() / status.sizeBytes) * 100).roundToInt().coerceIn(0, 100)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            Notification.Builder(context)
        }
        builder
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("NAI Blue transfer")
            .setContentText("$progress% complete")
            .setProgress(100, progress, false)
            .setOngoing(status.state !in setOf(TransferState.CANCELLED, TransferState.SUCCEEDED, TransferState.FAILED))
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_PROGRESS)

        when (status.state) {
            TransferState.PAUSED -> builder.addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_media_play,
                    "Resume",
                    action(context, status.transferId, ACTION_RESUME, 1),
                ).build(),
            )
            TransferState.RETRY, TransferState.BLOCKED, TransferState.FAILED -> builder.addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_popup_sync,
                    "Retry",
                    action(context, status.transferId, ACTION_RETRY, 1),
                ).build(),
            )
            TransferState.QUEUED, TransferState.RUNNING -> builder.addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_media_pause,
                    "Pause",
                    action(context, status.transferId, ACTION_PAUSE, 1),
                ).build(),
            )
            else -> Unit
        }
        if (status.state !in setOf(TransferState.CANCELLED, TransferState.SUCCEEDED)) {
            builder.addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_menu_close_clear_cancel,
                    "Cancel",
                    action(context, status.transferId, ACTION_CANCEL, 2),
                ).build(),
            )
        }

        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
            builder.setContentIntent(
                PendingIntent.getActivity(
                    context,
                    notificationId(status.transferId),
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        return builder.build()
    }

    fun foregroundInfo(context: Context, status: TransferStatus): ForegroundInfo {
        val notification = notification(context, status)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(
                notificationId(status.transferId),
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            ForegroundInfo(notificationId(status.transferId), notification)
        }
    }

    fun update(context: Context, status: TransferStatus) {
        context.getSystemService(NotificationManager::class.java)
            ?.notify(notificationId(status.transferId), notification(context, status))
    }

    fun cancel(context: Context, transferId: String) {
        context.getSystemService(NotificationManager::class.java)
            ?.cancel(notificationId(transferId))
    }

    fun notificationId(transferId: String): Int =
        (transferId.hashCode() and 0x3fffffff) or 0x40000000

    /**
     * Posts a user-visible local alert when foreground generation stops (background pause,
     * error pause, or completion). Never throws if Android 13+ POST_NOTIFICATIONS is denied.
     */
    fun showGenerationAlert(
        context: Context,
        title: String,
        body: String,
    ): Pair<Boolean, Boolean> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
            if (!granted) {
                return false to true
            }
        }
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false to false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !manager.areNotificationsEnabled()) {
            return false to true
        }
        ensureGenerationChannel(manager)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, GENERATION_CHANNEL_ID)
        } else {
            Notification.Builder(context)
        }
        builder
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_STATUS)

        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            builder.setContentIntent(
                PendingIntent.getActivity(
                    context,
                    GENERATION_ALERT_ID,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        return try {
            manager.notify(GENERATION_ALERT_ID, builder.build())
            true to false
        } catch (_: SecurityException) {
            false to true
        }
    }

    fun cancelGenerationAlert(context: Context) {
        context.getSystemService(NotificationManager::class.java)?.cancel(GENERATION_ALERT_ID)
    }

    private fun ensureGenerationChannel(manager: NotificationManager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        manager.createNotificationChannel(
            NotificationChannel(
                GENERATION_CHANNEL_ID,
                "생성 상태 알림",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "앱이 백그라운드로 이동하거나 오류가 생겨 이미지 생성이 멈췄을 때 알립니다."
            },
        )
    }

    private fun action(
        context: Context,
        transferId: String,
        action: String,
        offset: Int,
    ): PendingIntent {
        val intent = Intent(context, TransferActionReceiver::class.java)
            .setAction(action)
            .putExtra(EXTRA_TRANSFER_ID, transferId)
        return PendingIntent.getBroadcast(
            context,
            notificationId(transferId) + offset,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "Large transfers",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Progress and controls for user-started NAI Blue transfers"
            },
        )
    }
}
