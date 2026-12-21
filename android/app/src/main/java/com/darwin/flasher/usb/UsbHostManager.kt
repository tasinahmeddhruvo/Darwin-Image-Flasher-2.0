package com.darwin.flasher.usb

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class UsbDeviceSummary(
    val deviceName: String,
    val vendorId: Int,
    val productId: Int,
    val manufacturerName: String?,
    val productName: String?,
    val serialNumber: String?,
    val interfaceClass: Int,
    val interfaceSubclass: Int,
    val interfaceProtocol: Int,
    val hasPermission: Boolean,
    val maxPacketSizeIn: Int,
    val maxPacketSizeOut: Int,
)

class UsbTransportException(message: String, val fatal: Boolean = true, cause: Throwable? = null) :
    IOException(message, cause)

interface UsbEventListener {
    fun onLog(level: String, source: String, message: String)
    fun onDeviceDetached(deviceName: String)
    fun onDeviceAttached(deviceName: String, vendorId: Int, productId: Int)
}

/**
 * Genuine rootless Android USB Host transport for USB-C OTG Fastboot / Fastbootd communication.
 * Does not execute su, shell commands, ADB, or Termux binaries.
 */
class UsbHostManager(
    private val context: Context,
    private val listener: UsbEventListener,
) {
    companion object {
        const val ACTION_USB_PERMISSION = "com.darwin.flasher.USB_PERMISSION"

        // Standard Google / AOSP Fastboot USB interface triplet
        const val FASTBOOT_CLASS = 0xFF
        const val FASTBOOT_SUBCLASS = 0x42
        const val FASTBOOT_PROTOCOL = 0x03

        // Safe per-call bulk transfer limit compatible across ARM64 Android kernels (usbfs max 16 KiB safe baseline)
        const val SAFE_BULK_CHUNK_BYTES = 16 * 1024

        // Known Android OEM bootloader vendor IDs used as secondary interface-inspection hint
        private val KNOWN_ANDROID_VIDS = setOf(
            0x18D1, // Google / Pixel / AOSP
            0x04E8, // Samsung
            0x2717, // Xiaomi
            0x2A70, // OnePlus
            0x22B8, // Motorola
            0x0BB4, // HTC
            0x1004, // LG
            0x0FCE, // Sony
            0x12D1, // Huawei
            0x2A45, // Meizu
            0x2E04, // Fairphone
            0x05C6, // Qualcomm
            0x0E8D, // MediaTek
            0x1782, // Unisoc / Spreadtrum
            0x19D2, // ZTE
            0x2C7C, // Quectel / generic
            0x0B05, // Asus
            0x17EF, // Lenovo
            0x22D9, // Oppo / Realme
            0x2D95, // Vivo
            0x2B4C, // Nothing / OEM fastboot
        )
    }

    private val usbManager: UsbManager =
        context.getSystemService(Context.USB_SERVICE) as UsbManager

    private val lock = Any()
    private var activeDevice: UsbDevice? = null
    private var activeInterface: UsbInterface? = null
    private var activeConnection: UsbDeviceConnection? = null
    private var endpointIn: UsbEndpoint? = null
    private var endpointOut: UsbEndpoint? = null

    private val receiverRegistered = AtomicBoolean(false)
    private var permissionLatch: CountDownLatch? = null
    @Volatile
    private var permissionGrantedResult: Boolean = false
    @Volatile
    private var pendingDeviceName: String? = null
    @Volatile
    private var transportFaulted: Boolean = false

    private val usbReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val device: UsbDevice? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
            }

            when (intent.action) {
                ACTION_USB_PERMISSION -> {
                    val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                    if (device == null || device.deviceName == pendingDeviceName) {
                        permissionGrantedResult = granted
                        permissionLatch?.countDown()
                    }
                    listener.onLog(
                        if (granted) "info" else "warn",
                        "USB",
                        if (granted) {
                            "USB permission granted for ${device?.deviceName ?: "device"}"
                        } else {
                            "USB permission denied by user for ${device?.deviceName ?: "device"}"
                        },
                    )
                }

                UsbManager.ACTION_USB_DEVICE_DETACHED -> {
                    val detachedName = device?.deviceName ?: return
                    listener.onLog("warn", "USB", "USB device detached: $detachedName")
                    val wasActive = synchronized(lock) { activeDevice?.deviceName == detachedName }
                    if (wasActive) {
                        transportFaulted = true
                        disconnectInternal()
                        listener.onDeviceDetached(detachedName)
                    }
                }

                UsbManager.ACTION_USB_DEVICE_ATTACHED -> {
                    if (device != null) {
                        listener.onLog(
                            "info",
                            "USB",
                            "USB device attached: ${device.deviceName} (VID=0x${device.vendorId.toString(16)}, PID=0x${device.productId.toString(16)})",
                        )
                        listener.onDeviceAttached(device.deviceName, device.vendorId, device.productId)
                    }
                }
            }
        }
    }

    fun registerReceiver() {
        if (receiverRegistered.compareAndSet(false, true)) {
            val filter = IntentFilter().apply {
                addAction(ACTION_USB_PERMISSION)
                addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
                addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(usbReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                context.registerReceiver(usbReceiver, filter)
            }
        }
    }

    fun unregisterReceiver() {
        if (receiverRegistered.compareAndSet(true, false)) {
            try {
                context.unregisterReceiver(usbReceiver)
            } catch (_: IllegalArgumentException) {
                // Receiver already unregistered
            }
        }
        disconnect()
    }

    private data class InterfaceMatch(
        val usbInterface: UsbInterface,
        val bulkIn: UsbEndpoint,
        val bulkOut: UsbEndpoint,
        val exactFastbootMatch: Boolean,
    )

    private fun findFastbootInterface(device: UsbDevice): InterfaceMatch? {
        var fallback: InterfaceMatch? = null
        for (i in 0 until device.interfaceCount) {
            val intf = device.getInterface(i)
            var bulkIn: UsbEndpoint? = null
            var bulkOut: UsbEndpoint? = null
            for (e in 0 until intf.endpointCount) {
                val ep = intf.getEndpoint(e)
                if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                    if (ep.direction == UsbConstants.USB_DIR_IN && bulkIn == null) {
                        bulkIn = ep
                    } else if (ep.direction == UsbConstants.USB_DIR_OUT && bulkOut == null) {
                        bulkOut = ep
                    }
                }
            }
            if (bulkIn != null && bulkOut != null) {
                val isExact = intf.interfaceClass == FASTBOOT_CLASS &&
                    intf.interfaceSubclass == FASTBOOT_SUBCLASS &&
                    intf.interfaceProtocol == FASTBOOT_PROTOCOL
                if (isExact) {
                    return InterfaceMatch(intf, bulkIn, bulkOut, exactFastbootMatch = true)
                }
                if (fallback == null &&
                    intf.interfaceClass == FASTBOOT_CLASS &&
                    device.vendorId in KNOWN_ANDROID_VIDS
                ) {
                    fallback = InterfaceMatch(intf, bulkIn, bulkOut, exactFastbootMatch = false)
                }
            }
        }
        return fallback
    }

    fun discoverFastbootDevices(): List<Pair<UsbDevice, UsbDeviceSummary>> {
        val result = mutableListOf<Pair<UsbDevice, UsbDeviceSummary>>()
        val deviceMap = usbManager.deviceList
        for (device in deviceMap.values) {
            val match = findFastbootInterface(device) ?: continue
            val hasPerm = usbManager.hasPermission(device)
            val summary = UsbDeviceSummary(
                deviceName = device.deviceName,
                vendorId = device.vendorId,
                productId = device.productId,
                manufacturerName = if (hasPerm) safeRead { device.manufacturerName } else null,
                productName = if (hasPerm) safeRead { device.productName } else null,
                serialNumber = if (hasPerm) safeRead { device.serialNumber } else null,
                interfaceClass = match.usbInterface.interfaceClass,
                interfaceSubclass = match.usbInterface.interfaceSubclass,
                interfaceProtocol = match.usbInterface.interfaceProtocol,
                hasPermission = hasPerm,
                maxPacketSizeIn = match.bulkIn.maxPacketSize,
                maxPacketSizeOut = match.bulkOut.maxPacketSize,
            )
            result.add(device to summary)
        }
        return result
    }

    fun listAllConnectedDevicesCount(): Int = usbManager.deviceList.size

    fun requestPermissionBlocking(device: UsbDevice, timeoutMs: Long = 30_000L): Boolean {
        if (usbManager.hasPermission(device)) return true
        registerReceiver()

        val latch = CountDownLatch(1)
        permissionLatch = latch
        permissionGrantedResult = false
        pendingDeviceName = device.deviceName

        val flags = when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE ->
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            else -> PendingIntent.FLAG_UPDATE_CURRENT
        }

        val intent = Intent(ACTION_USB_PERMISSION).apply {
            setPackage(context.packageName)
        }
        val pendingIntent = PendingIntent.getBroadcast(context, 0, intent, flags)
        listener.onLog("info", "USB", "Requesting Android USB Host permission for ${device.deviceName}")
        usbManager.requestPermission(device, pendingIntent)

        val completed = latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        permissionLatch = null
        pendingDeviceName = null
        if (!completed) {
            listener.onLog("error", "USB", "Timed out waiting for USB permission dialog (${timeoutMs}ms)")
            return false
        }
        return permissionGrantedResult && usbManager.hasPermission(device)
    }

    fun openDevice(device: UsbDevice): UsbDeviceSummary {
        if (!usbManager.hasPermission(device)) {
            throw UsbTransportException("USB permission has not been granted for ${device.deviceName}", fatal = false)
        }
        val match = findFastbootInterface(device)
            ?: throw UsbTransportException(
                "No Fastboot bulk interface (0xFF/0x42/0x03) found on ${device.deviceName}",
                fatal = false,
            )

        synchronized(lock) {
            disconnectInternal()
            val conn = usbManager.openDevice(device)
                ?: throw UsbTransportException("UsbManager.openDevice() returned null for ${device.deviceName}")

            if (!conn.claimInterface(match.usbInterface, true)) {
                conn.close()
                throw UsbTransportException("Failed to claim USB Fastboot interface #${match.usbInterface.id}")
            }

            activeDevice = device
            activeInterface = match.usbInterface
            activeConnection = conn
            endpointIn = match.bulkIn
            endpointOut = match.bulkOut
            transportFaulted = false

            listener.onLog(
                "info",
                "USB",
                "Claimed ${if (match.exactFastbootMatch) "Fastboot" else "vendor-matched"} interface #${match.usbInterface.id} " +
                    "(IN maxPkt=${match.bulkIn.maxPacketSize}, OUT maxPkt=${match.bulkOut.maxPacketSize})",
            )

            return UsbDeviceSummary(
                deviceName = device.deviceName,
                vendorId = device.vendorId,
                productId = device.productId,
                manufacturerName = safeRead { device.manufacturerName },
                productName = safeRead { device.productName },
                serialNumber = safeRead { device.serialNumber },
                interfaceClass = match.usbInterface.interfaceClass,
                interfaceSubclass = match.usbInterface.interfaceSubclass,
                interfaceProtocol = match.usbInterface.interfaceProtocol,
                hasPermission = true,
                maxPacketSizeIn = match.bulkIn.maxPacketSize,
                maxPacketSizeOut = match.bulkOut.maxPacketSize,
            )
        }
    }

    fun waitForReconnect(timeoutMs: Long = 25_000L, initialDelayMs: Long = 1500L): UsbDeviceSummary {
        listener.onLog("info", "USB", "Waiting for target device to re-enumerate over USB-C OTG...")
        disconnect()
        Thread.sleep(initialDelayMs)
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val found = discoverFastbootDevices()
            if (found.isNotEmpty()) {
                val (dev, _) = found.first()
                if (!usbManager.hasPermission(dev)) {
                    val granted = requestPermissionBlocking(dev, timeoutMs = 20_000L)
                    if (!granted) {
                        throw UsbTransportException("USB permission denied after target re-enumeration", fatal = false)
                    }
                }
                return openDevice(dev)
            }
            Thread.sleep(500L)
        }
        throw UsbTransportException(
            "Timed out after ${timeoutMs / 1000}s waiting for Fastboot/Fastbootd device to reconnect over USB OTG",
            fatal = true,
        )
    }

    fun isConnected(): Boolean = synchronized(lock) {
        activeConnection != null && endpointIn != null && endpointOut != null && !transportFaulted
    }

    fun getCurrentSummary(): UsbDeviceSummary? = synchronized(lock) {
        val dev = activeDevice ?: return null
        val intf = activeInterface ?: return null
        val epIn = endpointIn ?: return null
        val epOut = endpointOut ?: return null
        val hasPerm = usbManager.hasPermission(dev)
        UsbDeviceSummary(
            deviceName = dev.deviceName,
            vendorId = dev.vendorId,
            productId = dev.productId,
            manufacturerName = if (hasPerm) safeRead { dev.manufacturerName } else null,
            productName = if (hasPerm) safeRead { dev.productName } else null,
            serialNumber = if (hasPerm) safeRead { dev.serialNumber } else null,
            interfaceClass = intf.interfaceClass,
            interfaceSubclass = intf.interfaceSubclass,
            interfaceProtocol = intf.interfaceProtocol,
            hasPermission = hasPerm,
            maxPacketSizeIn = epIn.maxPacketSize,
            maxPacketSizeOut = epOut.maxPacketSize,
        )
    }

    fun bulkWrite(
        data: ByteArray,
        offset: Int = 0,
        length: Int = data.size - offset,
        timeoutMs: Int = 10_000,
    ) {
        if (transportFaulted) {
            throw UsbTransportException("Transport is in faulted state; refusing further USB writes", fatal = true)
        }
        var sent = 0
        while (sent < length) {
            val chunkLen = minOf(SAFE_BULK_CHUNK_BYTES, length - sent)
            val chunk = if (offset + sent == 0 && chunkLen == data.size) {
                data
            } else {
                data.copyOfRange(offset + sent, offset + sent + chunkLen)
            }
            val (conn, epOut) = synchronized(lock) {
                val c = activeConnection
                val e = endpointOut
                if (c == null || e == null || transportFaulted) {
                    throw UsbTransportException("USB device disconnected during bulk OUT transfer", fatal = true)
                }
                c to e
            }

            val written = conn.bulkTransfer(epOut, chunk, chunkLen, timeoutMs)
            if (written < 0) {
                transportFaulted = true
                throw UsbTransportException(
                    "USB bulk OUT transfer failed (rc=$written, sent=$sent/$length, timeout=${timeoutMs}ms)",
                    fatal = true,
                )
            }
            if (written == 0) {
                transportFaulted = true
                throw UsbTransportException(
                    "USB bulk OUT transfer stalled (0 bytes written at offset $sent/$length)",
                    fatal = true,
                )
            }
            sent += written
        }
    }

    fun bulkRead(maxBytes: Int = 256, timeoutMs: Int = 10_000): ByteArray {
        if (transportFaulted) {
            throw UsbTransportException("Transport is in faulted state; refusing USB read", fatal = true)
        }
        val (conn, epIn) = synchronized(lock) {
            val c = activeConnection
            val e = endpointIn
            if (c == null || e == null || transportFaulted) {
                throw UsbTransportException("USB device disconnected before bulk IN transfer", fatal = true)
            }
            c to e
        }

        val buffer = ByteArray(maxBytes)
        val read = conn.bulkTransfer(epIn, buffer, maxBytes, timeoutMs)
        if (read < 0) {
            throw UsbTransportException(
                "USB bulk IN transfer failed or timed out (rc=$read, timeout=${timeoutMs}ms)",
                fatal = true,
            )
        }
        return buffer.copyOfRange(0, read)
    }

    fun disconnect() {
        synchronized(lock) {
            disconnectInternal()
        }
    }

    private fun disconnectInternal() {
        val conn = activeConnection
        val intf = activeInterface
        activeConnection = null
        activeInterface = null
        activeDevice = null
        endpointIn = null
        endpointOut = null
        if (conn != null) {
            try {
                if (intf != null) {
                    conn.releaseInterface(intf)
                }
            } catch (_: Exception) {
                // Best effort release on disconnect
            }
            try {
                conn.close()
            } catch (_: Exception) {
                // Best effort close
            }
        }
    }

    private fun <T> safeRead(block: () -> T?): T? = try {
        block()
    } catch (_: SecurityException) {
        null
    }
}
