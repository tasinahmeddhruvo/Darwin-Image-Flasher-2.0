package com.darwin.flasher.fastboot

import com.darwin.flasher.usb.UsbHostManager
import com.darwin.flasher.usb.UsbTransportException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

data class FastbootResponse(
    val status: String, // OKAY, FAIL, DATA
    val payload: String,
    val infoMessages: List<String>,
    val dataLength: Long = 0L,
)

data class TransferProgress(
    val phase: String, // downloading | flashing | verifying | decompressing
    val bytesSent: Long,
    val totalBytes: Long,
    val bytesPerSec: Long,
    val chunkIndex: Int,
    val chunkCount: Int,
    val detail: String,
)

/**
 * Genuine AOSP Fastboot wire protocol engine running directly over UsbHostManager bulk endpoints.
 * Protocol specification:
 *  - Commands: ASCII/UTF-8 packets up to 64 bytes sent via bulk OUT.
 *  - Responses: 4-byte ASCII prefix (`INFO`, `OKAY`, `FAIL`, `DATA`, `TEXT`) + payload via bulk IN.
 *  - Download: `download:<8-hex-length>` -> expect `DATA<8-hex-length>` -> bulk OUT payload -> expect `OKAY`/`FAIL`.
 */
class FastbootEngine(
    private val usb: UsbHostManager,
    private val onLog: (level: String, source: String, message: String) -> Unit,
) {
    companion object {
        const val MAX_COMMAND_BYTES = 64
        const val MAX_PACKET_BYTES = 256
        const val DEFAULT_CMD_TIMEOUT_MS = 15_000
        const val FLASH_CMD_TIMEOUT_MS = 180_000
        const val DOWNLOAD_STREAM_CHUNK_BYTES = 256 * 1024 // Read from disk in 256 KiB buffers, write in 16 KiB USB packets

        // Safety allowlist / blocklist for destructive command guard
        private val BLOCKED_COMMAND_PREFIXES = listOf(
            "erase userdata",
            "erase metadata",
            "erase persist",
            "erase efs",
            "erase modem",
            "erase bootloader",
            "format",
        )
    }

    private val cancelRequested = AtomicBoolean(false)

    fun resetCancellation() {
        cancelRequested.set(false)
    }

    fun cancelActiveOperation() {
        cancelRequested.set(true)
        onLog("warn", "FASTBOOT", "Cancellation requested by user")
    }

    @Synchronized
    fun sendCommand(command: String, timeoutMs: Int = DEFAULT_CMD_TIMEOUT_MS): FastbootResponse {
        val normalized = command.trim()
        val lower = normalized.lowercase(Locale.US)
        if (BLOCKED_COMMAND_PREFIXES.any { lower.startsWith(it) }) {
            throw SecurityException("Safety guard blocked destructive Fastboot command: $normalized")
        }

        val cmdBytes = normalized.toByteArray(StandardCharsets.UTF_8)
        if (cmdBytes.isEmpty() || cmdBytes.size > MAX_COMMAND_BYTES) {
            throw IllegalArgumentException(
                "Invalid Fastboot command length ${cmdBytes.size} (must be 1..$MAX_COMMAND_BYTES bytes)",
            )
        }

        onLog("info", "FASTBOOT", "TX > $normalized")
        usb.bulkWrite(cmdBytes, 0, cmdBytes.size, timeoutMs)
        return readResponse(timeoutMs)
    }

    private fun readResponse(timeoutMs: Int): FastbootResponse {
        val infoMessages = mutableListOf<String>()
        val textBuffer = StringBuilder()

        while (true) {
            if (cancelRequested.get()) {
                throw UsbTransportException("Operation cancelled by user", fatal = false)
            }
            val packet = usb.bulkRead(MAX_PACKET_BYTES, timeoutMs)
            if (packet.size < 4) {
                throw UsbTransportException("Malformed Fastboot response (<4 bytes, got ${packet.size})", fatal = true)
            }

            val prefix = String(packet, 0, 4, StandardCharsets.US_ASCII)
            val body = if (packet.size > 4) {
                String(packet, 4, packet.size - 4, StandardCharsets.UTF_8).trimEnd('\u0000')
            } else {
                ""
            }

            when (prefix) {
                "INFO" -> {
                    infoMessages.add(body)
                    onLog("info", "FASTBOOT", "RX INFO: $body")
                }

                "TEXT" -> {
                    textBuffer.append(body)
                    onLog("info", "FASTBOOT", "RX TEXT: $body")
                }

                "OKAY" -> {
                    onLog("info", "FASTBOOT", "RX OKAY: $body")
                    return FastbootResponse(
                        status = "OKAY",
                        payload = body.ifEmpty { textBuffer.toString() },
                        infoMessages = infoMessages,
                    )
                }

                "FAIL" -> {
                    onLog("error", "FASTBOOT", "RX FAIL: $body")
                    return FastbootResponse(
                        status = "FAIL",
                        payload = body,
                        infoMessages = infoMessages,
                    )
                }

                "DATA" -> {
                    val length = try {
                        body.trim().toLong(16)
                    } catch (e: NumberFormatException) {
                        throw UsbTransportException("Invalid DATA hex length from target: '$body'", fatal = true, cause = e)
                    }
                    onLog("info", "FASTBOOT", "RX DATA: 0x${body.trim()} ($length bytes)")
                    return FastbootResponse(
                        status = "DATA",
                        payload = body,
                        infoMessages = infoMessages,
                        dataLength = length,
                    )
                }

                else -> {
                    throw UsbTransportException("Unknown Fastboot protocol prefix '$prefix' (body='$body')", fatal = true)
                }
            }
        }
    }

    @Synchronized
    fun getVar(variable: String, timeoutMs: Int = DEFAULT_CMD_TIMEOUT_MS): FastbootResponse {
        return sendCommand("getvar:$variable", timeoutMs)
    }

    @Synchronized
    fun getAllVars(timeoutMs: Int = 20_000): Map<String, String> {
        val resp = sendCommand("getvar:all", timeoutMs)
        val parsed = linkedMapOf<String, String>()
        for (line in resp.infoMessages) {
            val cleaned = line.removePrefix("(bootloader)").trim()
            val idx = cleaned.indexOf(':')
            if (idx > 0) {
                val key = cleaned.substring(0, idx).trim()
                val value = cleaned.substring(idx + 1).trim()
                if (key.isNotEmpty()) {
                    parsed[key] = value
                }
            }
        }
        if (resp.status == "FAIL") {
            onLog("warn", "FASTBOOT", "getvar:all returned FAIL: ${resp.payload} (parsed ${parsed.size} INFO lines)")
        }
        return parsed
    }

    @Synchronized
    fun downloadStream(
        sizeBytes: Long,
        stream: InputStream,
        chunkIndex: Int,
        chunkCount: Int,
        onProgress: (TransferProgress) -> Unit,
        timeoutMs: Int = FLASH_CMD_TIMEOUT_MS,
    ): FastbootResponse {
        if (sizeBytes <= 0L || sizeBytes > 0xFFFFFFFFL) {
            throw IllegalArgumentException("Fastboot download size out of 32-bit unsigned range: $sizeBytes")
        }

        val hexSize = String.format(Locale.US, "%08x", sizeBytes)
        val initResp = sendCommand("download:$hexSize", DEFAULT_CMD_TIMEOUT_MS)
        if (initResp.status != "DATA") {
            return initResp
        }
        if (initResp.dataLength != sizeBytes) {
            throw UsbTransportException(
                "Target requested ${initResp.dataLength} bytes instead of expected $sizeBytes bytes",
                fatal = true,
            )
        }

        val buffer = ByteArray(DOWNLOAD_STREAM_CHUNK_BYTES)
        var totalSent = 0L
        val startNs = System.nanoTime()
        var lastEmitMs = 0L

        while (totalSent < sizeBytes) {
            if (cancelRequested.get()) {
                throw UsbTransportException("USB image download cancelled at $totalSent/$sizeBytes bytes", fatal = true)
            }
            val remaining = (sizeBytes - totalSent).toInt().coerceAtMost(buffer.size)
            val read = stream.read(buffer, 0, remaining)
            if (read <= 0) {
                throw UsbTransportException(
                    "Unexpected EOF reading staged image at $totalSent/$sizeBytes bytes",
                    fatal = true,
                )
            }

            usb.bulkWrite(buffer, 0, read, timeoutMs = 20_000)
            totalSent += read

            val nowMs = System.currentTimeMillis()
            if (nowMs - lastEmitMs >= 150L || totalSent == sizeBytes) {
                lastEmitMs = nowMs
                val elapsedSec = ((System.nanoTime() - startNs) / 1_000_000_000.0).coerceAtLeast(0.001)
                val speed = (totalSent / elapsedSec).toLong()
                onProgress(
                    TransferProgress(
                        phase = "downloading",
                        bytesSent = totalSent,
                        totalBytes = sizeBytes,
                        bytesPerSec = speed,
                        chunkIndex = chunkIndex,
                        chunkCount = chunkCount,
                        detail = "Streaming chunk $chunkIndex/$chunkCount over USB bulk OUT",
                    ),
                )
            }
        }

        return readResponse(timeoutMs)
    }

    @Synchronized
    fun flashPartition(partitionName: String, timeoutMs: Int = FLASH_CMD_TIMEOUT_MS): FastbootResponse {
        val safeName = partitionName.trim()
        require(safeName.matches(Regex("^[a-zA-Z0-9_]+$"))) {
            "Refusing invalid partition name: '$safeName'"
        }
        return sendCommand("flash:$safeName", timeoutMs)
    }

    @Synchronized
    fun reboot(target: String = ""): FastbootResponse {
        val cmd = if (target.isBlank()) "reboot" else "reboot-${target.trim()}"
        return when (target.trim().lowercase(Locale.US)) {
            "" -> sendCommand("reboot", 15_000)
            "fastboot" -> sendCommand("reboot-fastboot", 15_000)
            "bootloader" -> sendCommand("reboot-bootloader", 15_000)
            "recovery" -> sendCommand("reboot-recovery", 15_000)
            else -> throw IllegalArgumentException("Unsupported reboot target: $cmd")
        }
    }
}
