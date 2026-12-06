package blue.bluehair.naiblue.transfer

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The Tauri plugin connects validated UI commands to durable scheduling only.
 * Transport code must install an executor before application capability changes.
 */
@TauriPlugin
class AndroidTransferPlugin(private val activity: Activity) : Plugin(activity) {
    private val store = TransferTicketStore(activity)
    private val scheduler = TransferScheduler(activity)
    private val backgroundJob = SupervisorJob()
    private val backgroundScope = CoroutineScope(backgroundJob + Dispatchers.IO)
    private val lifecycleRegistered = AtomicBoolean(false)
    private var lifecycleCallbacks: Application.ActivityLifecycleCallbacks? = null

    @Command
    fun schedule(invoke: Invoke) = respond(invoke) {
        val ticket = invoke.parseArgs(ScheduleArgs::class.java).ticket.snapshot()
        TransferTicketValidator.validate(ticket)
        val status = store.create(ticket)
        if (status.state in setOf(TransferState.QUEUED, TransferState.RETRY)) {
            scheduler.schedule(ticket, allowUserInitiatedJob = true)
        }
        status.toJs()
    }

    @Command
    fun pause(invoke: Invoke) = control(invoke) { transferId ->
        val status = store.pause(transferId)
        scheduler.cancel(transferId)
        TransferNotifications.cancel(activity, transferId)
        status
    }

    @Command
    fun resume(invoke: Invoke) = control(invoke) { transferId ->
        val status = store.resume(transferId)
        scheduler.cancel(transferId)
        scheduler.schedule(store.ticket(transferId), allowUserInitiatedJob = true)
        status
    }

    @Command
    fun cancel(invoke: Invoke) = control(invoke) { transferId ->
        val ticket = store.ticket(transferId)
        val status = store.cancel(transferId)
        scheduler.cancel(transferId)
        TransferNotifications.cancel(activity, transferId)
        sendRemoteCancel(ticket)
        status
    }

    @Command
    fun retry(invoke: Invoke) = control(invoke) { transferId ->
        val status = store.retry(transferId)
        scheduler.cancel(transferId)
        scheduler.schedule(store.ticket(transferId), allowUserInitiatedJob = true)
        status
    }

    @Command
    fun checkpoint(invoke: Invoke) = respond(invoke) {
        val args = invoke.parseArgs(CheckpointArgs::class.java)
        store.advance(args.transferId, args.checkpointBytes).toJs()
    }

    @Command
    fun status(invoke: Invoke) = control(invoke) { transferId ->
        store.status(transferId)
    }

    @Command
    fun recover(invoke: Invoke) = respond(invoke) {
        recoverTransfers()
        JSObject().apply {
            put("statuses", JSArray().apply {
                store.recoverInterrupted().forEach { put(it.toJs()) }
            })
        }
    }

    @Command
    fun configureCloudflare(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(CloudflarePairingArgs::class.java)
        } catch (_: RuntimeException) {
            invoke.reject("Cloudflare pairing rejected", "E_TRANSFER_INVALID")
            return
        }
        backgroundScope.launch {
            try {
                invoke.resolve(CloudflarePairingClient(activity).configure(args).toJs())
            } catch (_: IllegalArgumentException) {
                invoke.reject("Cloudflare pairing rejected", "E_TRANSFER_INVALID")
            } catch (_: RuntimeException) {
                invoke.reject("Cloudflare pairing failed", "E_TRANSFER_PAIRING")
            }
        }
    }

    @Command
    fun exportToGallery(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(ExportToGalleryArgs::class.java)
        } catch (_: RuntimeException) {
            invoke.reject("Invalid gallery export payload", "E_EXPORT_INVALID")
            return
        }
        if (args.items.isEmpty()) {
            invoke.reject("Gallery export requires at least one item", "E_EXPORT_INVALID")
            return
        }
        val items = args.items.map { item ->
            GalleryExporter.ExportItemInput(
                relativePath = item.relativePath,
                albumSubdir = item.albumSubdir,
                displayName = item.displayName,
                mimeType = item.mimeType,
            )
        }
        backgroundScope.launch {
            try {
                val result = GalleryExporter.exportBatch(activity, items)
                invoke.resolve(result)
            } catch (_: RuntimeException) {
                invoke.reject("Gallery export failed", "E_EXPORT_FAILED")
            }
        }
    }

    @Command
    fun renameGalleryExport(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(RenameGalleryExportArgs::class.java)
        } catch (_: RuntimeException) {
            invoke.reject("Invalid rename arguments", "E_EXPORT_INVALID")
            return
        }
        backgroundScope.launch {
            try {
                val result = GalleryExporter.renameExported(activity, args.mediaUri, args.newDisplayName)
                invoke.resolve(result)
            } catch (_: IllegalArgumentException) {
                invoke.reject("Invalid rename arguments", "E_EXPORT_INVALID")
            } catch (_: SecurityException) {
                invoke.reject("Permission denied while renaming gallery item", "E_EXPORT_PERMISSION")
            } catch (_: RuntimeException) {
                invoke.reject("Gallery rename failed", "E_EXPORT_FAILED")
            }
        }
    }

    @Command
    fun setKeepScreenOn(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(SetKeepScreenOnArgs::class.java)
        } catch (_: RuntimeException) {
            invoke.reject("Invalid keep-screen-on payload", "E_TRANSFER_INVALID")
            return
        }
        activity.runOnUiThread {
            if (args.enabled) {
                activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            invoke.resolve(JSObject().put("applied", true))
        }
    }

    @Command
    fun notifyGenerationPaused(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(NotifyGenerationPausedArgs::class.java)
        } catch (_: RuntimeException) {
            invoke.reject("Notification title and body are required", "E_ALERT_INVALID")
            return
        }
        val title = args.title.trim()
        val body = args.body.trim()
        if (title.isEmpty() || body.isEmpty()) {
            invoke.reject("Notification title and body are required", "E_ALERT_INVALID")
            return
        }
        val (delivered, permissionRequired) = TransferNotifications.showGenerationAlert(activity, title, body)
        invoke.resolve(
            JSObject().apply {
                put("delivered", delivered)
                put("permissionRequired", permissionRequired)
            },
        )
    }

    @Command
    fun cancelGenerationAlert(invoke: Invoke) {
        TransferNotifications.cancelGenerationAlert(activity)
        invoke.resolve(JSObject().put("applied", true))
    }

    override fun load(webView: WebView) {
        super.load(webView)
        // Clear any stale keep-screen-on flag whenever the WebView reloads.
        activity.runOnUiThread {
            activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        registerLifecycleObserverOnce()
        TransferExecutionRegistry.installIfAbsent(CloudflareTransferExecutor(activity))
        // Recovery may run after background process recreation, so it never claims
        // a fresh UI gesture and therefore does not schedule a UIDT implicitly.
        try {
            recoverTransfers()
        } catch (_: RuntimeException) {
            // Durable state remains available for an explicit user retry.
        }
    }

    private fun registerLifecycleObserverOnce() {
        if (!lifecycleRegistered.compareAndSet(false, true)) return
        val app = activity.application ?: return
        val cb = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(act: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityStarted(act: Activity) = Unit
            override fun onActivityResumed(act: Activity) {
                if (act !== activity) return
                TransferNotifications.cancelGenerationAlert(activity)
                trigger(
                    "app-lifecycle",
                    JSObject().apply {
                        put("state", "resumed")
                        put("timestampMs", System.currentTimeMillis())
                    },
                )
            }

            override fun onActivityPaused(act: Activity) {
                if (act !== activity) return
                // Always drop keep-screen-on natively on pause so JS errors cannot leave it stuck.
                activity.runOnUiThread {
                    activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }

            override fun onActivityStopped(act: Activity) {
                if (act !== activity) return
                // Emit background transition on onStop (not onPause) so transient permission
                // dialogs or multi-window focus shifts do not falsely pause active generation.
                trigger(
                    "app-lifecycle",
                    JSObject().apply {
                        put("state", "paused")
                        put("timestampMs", System.currentTimeMillis())
                    },
                )
            }

            override fun onActivitySaveInstanceState(act: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(act: Activity) {
                if (act !== activity) return
                app.unregisterActivityLifecycleCallbacks(this)
                lifecycleCallbacks = null
                lifecycleRegistered.set(false)
                backgroundJob.cancel()
            }
        }
        lifecycleCallbacks = cb
        app.registerActivityLifecycleCallbacks(cb)
    }

    private fun recoverTransfers() {
        store.recoverInterrupted()
        store.pendingRemoteCancellations().forEach(::sendRemoteCancel)
        store.recoverableTickets().forEach { ticket ->
            scheduler.schedule(ticket, allowUserInitiatedJob = false)
        }
    }

    private fun sendRemoteCancel(ticket: TransferTicketSnapshot) {
        backgroundScope.launch {
            if (TransferExecutionRegistry.cancel(ticket) == TransferOutcome.Succeeded) {
                store.markRemoteCancelDelivered(ticket.transferId)
            }
        }
    }

    private fun control(
        invoke: Invoke,
        operation: (String) -> TransferStatus,
    ) = respond(invoke) {
        val transferId = invoke.parseArgs(TransferIdArgs::class.java).transferId
        TransferTicketValidator.validateTransferId(transferId)
        operation(transferId).toJs()
    }

    private inline fun respond(invoke: Invoke, operation: () -> JSObject) {
        try {
            invoke.resolve(operation())
        } catch (_: IllegalArgumentException) {
            invoke.reject("Transfer request rejected", "E_TRANSFER_INVALID")
        } catch (_: IllegalStateException) {
            invoke.reject("Transfer state rejected", "E_TRANSFER_STATE")
        } catch (_: RuntimeException) {
            invoke.reject("Transfer scheduling failed", "E_TRANSFER_NATIVE")
        }
    }
}
