package com.darwin.flasher.plugin

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResult
import com.darwin.flasher.fastboot.FastbootEngine
import com.darwin.flasher.fastboot.GsiFlashEngine
import com.darwin.flasher.fastboot.PartitionEntry
import com.darwin.flasher.fastboot.PreparedFlashPlan
import com.darwin.flasher.fastboot.TargetDeviceInfo
import com.darwin.flasher.fastboot.TargetDeviceInspector
import com.darwin.flasher.fastboot.TransferProgress
import com.darwin.flasher.image.GsiImageManager
import com.darwin.flasher.image.VerifiedGsiImage
import com.darwin.flasher.usb.UsbDeviceSummary
import com.darwin.flasher.usb.UsbEventListener
import com.darwin.flasher.usb.UsbHostManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@CapacitorPlugin(name = "DarwinFastboot")
class DarwinFastbootPlugin : Plugin() {
    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val logHistory = CopyOnWriteArrayList<String>()

    private lateinit var usbManager: UsbHostManager
    private lateinit var fastbootEngine: FastbootEngine
    private lateinit var deviceInspector: TargetDeviceInspector
    private lateinit var imageManager: GsiImageManager
    private lateinit var flashEngine: GsiFlashEngine

    @Volatile
    private var lastDeviceInfo: TargetDeviceInfo? = null
    @Volatile
    private var lastVerifiedImage: VerifiedGsiImage? = null
    @Volatile
    private var lastFlashedPartition: String? = null

    private val isoFormat = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

    override fun load() {
        super.load()
        usbManager = UsbHostManager(
            context = context,
            listener = object : UsbEventListener {
                override fun onLog(level: String, source: String, message: String) {
                    emitLog(level, source, message)
                }

                override fun onDeviceDetached(deviceName: String) {
                    val data = JSObject().apply {
                        put("deviceName", deviceName)
                        put("connected", false)
                    }
                    notifyListeners("usbDetached", data)
                    emitLog("warn", "USB", "Active target detached ($deviceName). All transfers aborted.")
                }

                override fun onDeviceAttached(deviceName: String, vendorId: Int, productId: Int) {
                    val data = JSObject().apply {
                        put("deviceName", deviceName)
                        put("vendorId", vendorId)
                        put("productId", productId)
                    }
                    notifyListeners("usbAttached", data)
                }
            },
        )
        usbManager.registerReceiver()

        fastbootEngine = FastbootEngine(usbManager) { level, source, msg -> emitLog(level, source, msg) }
        deviceInspector = TargetDeviceInspector(fastbootEngine)
        imageManager = GsiImageManager(context) { level, source, msg -> emitLog(level, source, msg) }
        flashEngine = GsiFlashEngine(
            usb = usbManager,
            fastboot = fastbootEngine,
            inspector = deviceInspector,
            imageManager = imageManager,
        ) { level, source, msg -> emitLog(level, source, msg) }

        emitLog("info", "SYSTEM", "Darwin native USB Host engine initialized (API ${Build.VERSION.SDK_INT}, ABI=${Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown"}, rootless)")
    }

    override fun handleOnDestroy() {
        try {
            fastbootEngine.cancelActiveOperation()
            usbManager.unregisterReceiver()
            ioExecutor.shutdownNow()
        } catch (_: Exception) {
            // Safe teardown
        }
        super.handleOnDestroy()
    }

    private fun emitLog(level: String, source: String, message: String) {
        val ts = synchronized(isoFormat) { isoFormat.format(Date()) }
        val line = "[$ts] [$level/$source] $message"
        logHistory.add(line)
        if (logHistory.size > 1500) {
            logHistory.removeAt(0)
        }
        val payload = JSObject().apply {
            put("timestamp", ts)
            put("level", level)
            put("source", source)
            put("message", message)
        }
        notifyListeners("log", payload)
    }

    private fun emitProgress(progress: TransferProgress) {
        val payload = JSObject().apply {
            put("phase", progress.phase)
            put("bytesSent", progress.bytesSent)
            put("totalBytes", progress.totalBytes)
            put("bytesPerSec", progress.bytesPerSec)
            put("chunkIndex", progress.chunkIndex)
            put("chunkCount", progress.chunkCount)
            put("detail", progress.detail)
        }
        notifyListeners("transferProgress", payload)
    }

    @PluginMethod
    fun getEnvironment(call: PluginCall) {
        val res = JSObject().apply {
            put("runtime", "capacitor-android")
            put("sdkInt", Build.VERSION.SDK_INT)
            put("abis", JSArray(Build.SUPPORTED_ABIS.toList()))
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("rootRequired", false)
            put("connected", usbManager.isConnected())
            put("availableStorageBytes", imageManager.getAvailableCacheBytes())
            put("usbDeviceCount", usbManager.listAllConnectedDevicesCount())
        }
        call.resolve(res)
    }

    @PluginMethod
    fun connectTargetDevice(call: PluginCall) {
        ioExecutor.execute {
            try {
                val found = usbManager.discoverFastbootDevices()
                if (found.isEmpty()) {
                    val total = usbManager.listAllConnectedDevicesCount()
                    call.reject(
                        "No Fastboot USB device found ($total USB device(s) visible on bus). " +
                            "Confirm the target phone is in Fastboot or Fastbootd mode and connected via a data-capable USB-C OTG cable.",
                    )
                    return@execute
                }

                val (device, summary) = found.first()
                if (!summary.hasPermission) {
                    val granted = usbManager.requestPermissionBlocking(device, timeoutMs = 30_000L)
                    if (!granted) {
                        call.reject("Android USB Host permission was denied or timed out.")
                        return@execute
                    }
                }

                val opened = usbManager.openDevice(device)
                call.resolve(deviceSummaryToJs(opened))
            } catch (e: Exception) {
                emitLog("error", "USB", "Connect failed: ${e.message}")
                call.reject(e.message ?: "Failed to connect to Fastboot USB device")
            }
        }
    }

    @PluginMethod
    fun disconnectTargetDevice(call: PluginCall) {
        ioExecutor.execute {
            fastbootEngine.cancelActiveOperation()
            usbManager.disconnect()
            lastDeviceInfo = null
            emitLog("info", "USB", "Disconnected target USB session")
            call.resolve(JSObject().apply { put("connected", false) })
        }
    }

    @PluginMethod
    fun detectFastbootMode(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection. Connect a target device first.")
                    return@execute
                }
                val (mode, isUserspace) = deviceInspector.detectMode()
                val res = JSObject().apply {
                    put("mode", mode)
                    put("isUserspace", isUserspace)
                    put("product", fastbootEngine.getVar("product").takeIf { it.status == "OKAY" }?.payload)
                }
                call.resolve(res)
            } catch (e: Exception) {
                emitLog("error", "FASTBOOT", "Detect mode failed: ${e.message}")
                call.reject(e.message ?: "Failed to query target mode")
            }
        }
    }

    @PluginMethod
    fun detectFastbootd(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection. Connect a target device first.")
                    return@execute
                }
                val userspaceResp = fastbootEngine.getVar("is-userspace")
                val slotResp = fastbootEngine.getVar("current-slot")
                val sysSizeResp = fastbootEngine.getVar("partition-size:system")
                val superResp = fastbootEngine.getVar("super-partition-name")
                val allVars = fastbootEngine.getAllVars()

                val isUserspace = userspaceResp.status == "OKAY" && userspaceResp.payload.trim().equals("yes", true)
                val res = JSObject().apply {
                    put("inFastbootd", isUserspace)
                    put("isUserspaceRaw", if (userspaceResp.status == "OKAY") userspaceResp.payload else null)
                    put("currentSlot", if (slotResp.status == "OKAY") slotResp.payload else null)
                    put("systemPartitionSize", if (sysSizeResp.status == "OKAY") sysSizeResp.payload else null)
                    put("superPartitionName", if (superResp.status == "OKAY") superResp.payload else null)
                    put("varCount", allVars.size)
                }
                call.resolve(res)
            } catch (e: Exception) {
                emitLog("error", "FASTBOOTD", "Fastbootd check failed: ${e.message}")
                call.reject(e.message ?: "Fastbootd detection failed")
            }
        }
    }

    @PluginMethod
    fun rebootToFastbootd(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val resp = fastbootEngine.reboot("fastboot")
                if (resp.status != "OKAY") {
                    call.reject("Target rejected reboot-fastboot: ${resp.payload}")
                    return@execute
                }
                val reconnected = usbManager.waitForReconnect(timeoutMs = 30_000L, initialDelayMs = 2000L)
                val (mode, isUserspace) = deviceInspector.detectMode()
                val res = JSObject().apply {
                    put("mode", mode)
                    put("isUserspace", isUserspace)
                    put("device", deviceSummaryToJs(reconnected))
                }
                call.resolve(res)
            } catch (e: Exception) {
                emitLog("error", "FASTBOOTD", "Reboot to Fastbootd failed: ${e.message}")
                call.reject(e.message ?: "Failed to enter Fastbootd")
            }
        }
    }

    @PluginMethod
    fun readDeviceInfo(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val info = deviceInspector.readFullDeviceInfo()
                lastDeviceInfo = info
                call.resolve(deviceInfoToJs(info))
            } catch (e: Exception) {
                emitLog("error", "INFO", "Failed reading device info: ${e.message}")
                call.reject(e.message ?: "Failed reading device info")
            }
        }
    }

    @PluginMethod
    fun scanPartitions(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val parts = deviceInspector.scanPartitions()
                lastDeviceInfo = lastDeviceInfo?.copy(partitions = parts)
                val arr = JSArray()
                for (p in parts) arr.put(partitionToJs(p))
                call.resolve(JSObject().apply { put("partitions", arr) })
            } catch (e: Exception) {
                emitLog("error", "PARTITIONS", "Scan partitions failed: ${e.message}")
                call.reject(e.message ?: "Failed scanning partitions")
            }
        }
    }

    @PluginMethod
    fun pickAndVerifyGsi(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "handleImagePicked")
    }

    @ActivityCallback
    private fun handleImagePicked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK) {
            call.reject("Image selection cancelled")
            return
        }
        val uri: Uri = result.data?.data ?: run {
            call.reject("No file URI returned by Storage Access Framework")
            return
        }

        ioExecutor.execute {
            try {
                val verified = imageManager.stageAndVerify(uri) { read, total, detail ->
                    emitProgress(
                        TransferProgress(
                            phase = "decompressing",
                            bytesSent = read,
                            totalBytes = total,
                            bytesPerSec = 0L,
                            chunkIndex = 1,
                            chunkCount = 1,
                            detail = detail,
                        ),
                    )
                }
                lastVerifiedImage = verified
                call.resolve(imageToJs(verified))
            } catch (e: Exception) {
                emitLog("error", "IMAGE", "Image verification failed: ${e.message}")
                call.reject(e.message ?: "Image verification failed")
            }
        }
    }

    @PluginMethod
    fun checkPartitionCapacity(call: PluginCall) {
        ioExecutor.execute {
            try {
                val dev = lastDeviceInfo ?: run {
                    call.reject("Read device information before checking partition capacity.")
                    return@execute
                }
                val img = lastVerifiedImage ?: run {
                    call.reject("Select and verify a GSI image before checking partition capacity.")
                    return@execute
                }
                val requested = call.getString("targetPartition")
                val plan = flashEngine.checkPartitionCapacity(dev, img, requested)
                call.resolve(planToJs(plan))
            } catch (e: Exception) {
                emitLog("error", "CAPACITY", "Capacity check failed: ${e.message}")
                call.reject(e.message ?: "Capacity check failed")
            }
        }
    }

    @PluginMethod
    fun prepareFlash(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val freshInfo = deviceInspector.readFullDeviceInfo()
                lastDeviceInfo = freshInfo
                val img = lastVerifiedImage ?: run {
                    call.reject("Verify a GSI image first.")
                    return@execute
                }
                val requested = call.getString("targetPartition")
                val plan = flashEngine.checkPartitionCapacity(freshInfo, img, requested)
                call.resolve(planToJs(plan))
            } catch (e: Exception) {
                emitLog("error", "FLASH", "Prepare flash failed: ${e.message}")
                call.reject(e.message ?: "Prepare flash failed")
            }
        }
    }

    @PluginMethod
    fun flashGsi(call: PluginCall) {
        val planId = call.getString("planId") ?: ""
        val userConfirmed = call.getBoolean("userConfirmed", false) ?: false

        ioExecutor.execute {
            try {
                val outcome = flashEngine.executeFlash(planId, userConfirmed) { progress ->
                    emitProgress(progress)
                }
                lastFlashedPartition = outcome.targetPartition
                val res = JSObject().apply {
                    put("success", outcome.success)
                    put("targetPartition", outcome.targetPartition)
                    put("bytesTransferred", outcome.bytesTransferred)
                    put("fastbootResponseStatus", outcome.fastbootResponseStatus)
                    put("fastbootResponseMessage", outcome.fastbootResponseMessage)
                    put("verificationSummary", outcome.verificationSummary)
                }
                call.resolve(res)
            } catch (e: Exception) {
                emitLog("error", "FLASH", "Flash aborted: ${e.message}")
                call.reject(e.message ?: "Flash aborted")
            }
        }
    }

    @PluginMethod
    fun verifyFlash(call: PluginCall) {
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val target = call.getString("targetPartition") ?: lastFlashedPartition
                    ?: run {
                        call.reject("No target partition specified or previously flashed.")
                        return@execute
                    }
                val (ok, note) = flashEngine.verifyPostFlash(target)
                call.resolve(
                    JSObject().apply {
                        put("verified", ok)
                        put("targetPartition", target)
                        put("summary", note)
                    },
                )
            } catch (e: Exception) {
                emitLog("error", "VERIFY", "Verify failed: ${e.message}")
                call.reject(e.message ?: "Verification failed")
            }
        }
    }

    @PluginMethod
    fun rebootTarget(call: PluginCall) {
        val target = call.getString("target") ?: ""
        ioExecutor.execute {
            try {
                if (!usbManager.isConnected()) {
                    call.reject("No active USB Fastboot connection.")
                    return@execute
                }
                val resp = fastbootEngine.reboot(target)
                if (resp.status != "OKAY") {
                    call.reject("Reboot rejected: ${resp.payload}")
                    return@execute
                }
                usbManager.disconnect()
                call.resolve(
                    JSObject().apply {
                        put("status", resp.status)
                        put("message", resp.payload.ifBlank { "Reboot command sent" })
                    },
                )
            } catch (e: Exception) {
                emitLog("error", "REBOOT", "Reboot failed: ${e.message}")
                call.reject(e.message ?: "Reboot failed")
            }
        }
    }

    @PluginMethod
    fun cancelOperation(call: PluginCall) {
        fastbootEngine.cancelActiveOperation()
        call.resolve(JSObject().apply { put("cancelled", true) })
    }

    @PluginMethod
    fun exportLogs(call: PluginCall) {
        ioExecutor.execute {
            try {
                val filename = "darwin-fastboot-log-${System.currentTimeMillis()}.txt"
                val outFile = File(context.getExternalFilesDir(null) ?: context.cacheDir, filename)
                FileOutputStream(outFile).use { fos ->
                    fos.write(logHistory.joinToString("\n").toByteArray(Charsets.UTF_8))
                }
                call.resolve(
                    JSObject().apply {
                        put("filePath", outFile.absolutePath)
                        put("lineCount", logHistory.size)
                        put("content", logHistory.joinToString("\n"))
                    },
                )
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed to export logs")
            }
        }
    }

    private fun deviceSummaryToJs(s: UsbDeviceSummary): JSObject = JSObject().apply {
        put("deviceName", s.deviceName)
        put("vendorId", s.vendorId)
        put("productId", s.productId)
        put("manufacturerName", s.manufacturerName)
        put("productName", s.productName)
        put("serialNumber", s.serialNumber)
        put("interfaceClass", s.interfaceClass)
        put("interfaceSubclass", s.interfaceSubclass)
        put("interfaceProtocol", s.interfaceProtocol)
        put("hasPermission", s.hasPermission)
        put("maxPacketSizeIn", s.maxPacketSizeIn)
        put("maxPacketSizeOut", s.maxPacketSizeOut)
    }

    private fun partitionToJs(p: PartitionEntry): JSObject = JSObject().apply {
        put("name", p.name)
        put("sizeBytes", p.sizeBytes)
        put("type", p.type)
        put("isLogical", p.isLogical)
        put("hasSlot", p.hasSlot)
    }

    private fun deviceInfoToJs(info: TargetDeviceInfo): JSObject = JSObject().apply {
        put("mode", info.mode)
        put("isUserspace", info.isUserspace)
        put("product", info.product)
        put("model", info.model)
        put("bootloaderVersion", info.bootloaderVersion)
        put("unlocked", info.unlocked)
        put("currentSlot", info.currentSlot)
        put("slotCount", info.slotCount)
        put("hasSlots", info.hasSlots)
        put("dynamicPartitions", info.dynamicPartitions)
        put("superPartitionName", info.superPartitionName)
        put("fastbootdAvailable", info.fastbootdAvailable)
        put("maxDownloadSizeBytes", info.maxDownloadSizeBytes)
        put("partitions", JSArray().apply { info.partitions.forEach { put(partitionToJs(it)) } })
        val varsObj = JSObject()
        info.variables.forEach { (k, v) -> varsObj.put(k, v) }
        put("variables", varsObj)
    }

    private fun imageToJs(img: VerifiedGsiImage): JSObject = JSObject().apply {
        put("displayName", img.displayName)
        put("compressionFormat", img.compressionFormat)
        put("imageFormat", img.imageFormat)
        put("compressedSizeBytes", img.compressedSizeBytes)
        put("stagedFileBytes", img.stagedFileBytes)
        put("flashableLogicalBytes", img.flashableLogicalBytes)
        put("sha256Hex", img.sha256Hex)
        put("arm64Status", img.arm64Status)
        put("arm64Note", img.arm64Note)
        put("availableStorageBytes", img.availableStorageBytes)
    }

    private fun planToJs(plan: PreparedFlashPlan): JSObject = JSObject().apply {
        put("planId", plan.planId)
        put("targetPartition", plan.targetPartition)
        put("targetSlot", plan.targetSlot)
        put("requiresFastbootd", plan.requiresFastbootd)
        put("inFastbootd", plan.inFastbootd)
        put("bootloaderUnlocked", plan.bootloaderUnlocked)
        put("imageName", plan.imageName)
        put("imageFormat", plan.imageFormat)
        put("stagedFileBytes", plan.stagedFileBytes)
        put("flashableLogicalBytes", plan.flashableLogicalBytes)
        put("partitionCapacityBytes", plan.partitionCapacityBytes)
        put("maxDownloadSizeBytes", plan.maxDownloadSizeBytes)
        put("chunkCount", plan.chunkCount)
        put("warnings", JSArray(plan.warnings))
        put("blockers", JSArray(plan.blockers))
        put("canFlash", plan.canFlash)
    }
}
