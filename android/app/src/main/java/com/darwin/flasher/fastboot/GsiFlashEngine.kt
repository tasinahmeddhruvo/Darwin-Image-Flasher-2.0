package com.darwin.flasher.fastboot

import com.darwin.flasher.image.GsiImageManager
import com.darwin.flasher.image.VerifiedGsiImage
import com.darwin.flasher.usb.UsbHostManager
import com.darwin.flasher.usb.UsbTransportException
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.util.UUID

data class PreparedFlashPlan(
    val planId: String,
    val targetPartition: String,
    val targetSlot: String?,
    val requiresFastbootd: Boolean,
    val inFastbootd: Boolean,
    val bootloaderUnlocked: String,
    val imageName: String,
    val imageFormat: String,
    val stagedFileBytes: Long,
    val flashableLogicalBytes: Long,
    val partitionCapacityBytes: Long?,
    val maxDownloadSizeBytes: Long?,
    val chunkCount: Int,
    val warnings: List<String>,
    val blockers: List<String>,
    val canFlash: Boolean,
)

data class FlashOutcome(
    val success: Boolean,
    val targetPartition: String,
    val bytesTransferred: Long,
    val fastbootResponseStatus: String,
    val fastbootResponseMessage: String,
    val verificationSummary: String,
)

/**
 * Safety-first GSI flash engine.
 * - Never assumes system / system_a / system_b exists.
 * - Never blindly erases userdata or any other partition.
 * - Requires explicit planId + userConfirmed == true gate.
 * - Immediately stops on fatal USB transport error.
 */
class GsiFlashEngine(
    private val usb: UsbHostManager,
    private val fastboot: FastbootEngine,
    private val inspector: TargetDeviceInspector,
    private val imageManager: GsiImageManager,
    private val onLog: (level: String, source: String, message: String) -> Unit,
) {
    @Volatile
    private var activePlan: PreparedFlashPlan? = null

    fun checkPartitionCapacity(
        deviceInfo: TargetDeviceInfo,
        image: VerifiedGsiImage,
        requestedPartition: String? = null,
    ): PreparedFlashPlan {
        val blockers = mutableListOf<String>()
        val warnings = mutableListOf<String>()

        // Resolve real target partition strictly from reported device partitions & slot
        val slot = deviceInfo.currentSlot
        val partitionMap = deviceInfo.partitions.associateBy { it.name }

        val resolvedPartition = when {
            !requestedPartition.isNullOrBlank() -> requestedPartition.trim()
            slot != null && partitionMap.containsKey("system_$slot") -> "system_$slot"
            partitionMap.containsKey("system") -> "system"
            partitionMap.containsKey("system_a") && !partitionMap.containsKey("system_b") -> "system_a"
            else -> ""
        }

        if (resolvedPartition.isEmpty() || !partitionMap.containsKey(resolvedPartition)) {
            blockers.add(
                if (resolvedPartition.isEmpty()) {
                    "Could not resolve a target system partition from device responses. Scan partitions in Fastbootd mode."
                } else {
                    "Partition '$resolvedPartition' was not reported by the target device."
                },
            )
        }

        val entry = partitionMap[resolvedPartition]
        val isLogical = entry?.isLogical == true || deviceInfo.dynamicPartitions == true
        val inFastbootd = deviceInfo.mode == "FASTBOOTD"

        if (isLogical && !inFastbootd) {
            blockers.add(
                "Target uses dynamic/logical partitions. Reboot into Fastbootd before flashing '$resolvedPartition'.",
            )
        }

        if (deviceInfo.unlocked == "no") {
            blockers.add("Bootloader reports unlocked=no. Refusing to flash unsigned/GSI system image.")
        } else if (deviceInfo.unlocked == "unknown") {
            warnings.add("Bootloader unlock state was not reported by getvar:unlocked. Confirm unlocked state manually.")
        }

        val capacity = entry?.sizeBytes
        if (capacity == null) {
            warnings.add(
                "Target did not report partition-size:$resolvedPartition. Capacity check cannot be mathematically verified.",
            )
        } else if (image.flashableLogicalBytes > capacity) {
            blockers.add(
                "Image logical size (${formatMiB(image.flashableLogicalBytes)}) exceeds '$resolvedPartition' capacity (${formatMiB(capacity)}).",
            )
        }

        if (image.arm64Status == "non_arm64") {
            blockers.add("Image appears to be non-ARM64 (${image.arm64Note}). Refusing to flash.")
        } else if (image.arm64Status == "unverified") {
            warnings.add("ARM64 architecture could not be definitively proven from headers. Double-check source.")
        }

        val maxDl = deviceInfo.maxDownloadSizeBytes
        if (maxDl != null && image.stagedFileBytes > maxDl) {
            if (image.imageFormat == "android_sparse") {
                blockers.add(
                    "Staged sparse image (${formatMiB(image.stagedFileBytes)}) exceeds device max-download-size (${formatMiB(maxDl)}). " +
                        "Fastboot resparse chunking is not implemented in-place for sparse inputs; pre-split image or flash smaller variant.",
                )
            } else {
                blockers.add(
                    "Staged raw image (${formatMiB(image.stagedFileBytes)}) exceeds device max-download-size (${formatMiB(maxDl)}). " +
                        "Use a sparse/smaller GSI matching target max-download-size.",
                )
            }
        }

        if (!usb.isConnected()) {
            blockers.add("Target USB Fastboot connection is not active.")
        }

        val plan = PreparedFlashPlan(
            planId = UUID.randomUUID().toString(),
            targetPartition = resolvedPartition.ifEmpty { "unresolved" },
            targetSlot = slot,
            requiresFastbootd = isLogical,
            inFastbootd = inFastbootd,
            bootloaderUnlocked = deviceInfo.unlocked ?: "unknown",
            imageName = image.displayName,
            imageFormat = image.imageFormat,
            stagedFileBytes = image.stagedFileBytes,
            flashableLogicalBytes = image.flashableLogicalBytes,
            partitionCapacityBytes = capacity,
            maxDownloadSizeBytes = maxDl,
            chunkCount = 1,
            warnings = warnings,
            blockers = blockers,
            canFlash = blockers.isEmpty(),
        )
        activePlan = plan
        return plan
    }

    fun executeFlash(
        planId: String,
        userConfirmed: Boolean,
        onProgress: (TransferProgress) -> Unit,
    ): FlashOutcome {
        val plan = activePlan ?: throw IllegalStateException("No prepared flash plan. Run Prepare Flash first.")
        if (plan.planId != planId) {
            throw SecurityException("Flash plan ID mismatch. Re-run Prepare Flash.")
        }
        if (!userConfirmed) {
            throw SecurityException("Explicit user confirmation is required before flashing.")
        }
        if (!plan.canFlash) {
            throw IllegalStateException("Flash blocked by safety checks: ${plan.blockers.joinToString("; ")}")
        }
        if (!usb.isConnected()) {
            throw UsbTransportException("USB device disconnected before flash start", fatal = true)
        }

        val stagedFile = File(imageManager.getStagedFile().absolutePath)
        if (!stagedFile.exists() || stagedFile.length() != plan.stagedFileBytes) {
            throw IllegalStateException("Staged GSI image missing or size changed on disk. Re-verify image.")
        }

        fastboot.resetCancellation()
        onLog(
            "warn",
            "FLASH",
            "Starting real Fastboot download (${formatMiB(plan.stagedFileBytes)}) -> flash:${plan.targetPartition}",
        )

        val dlResp = BufferedInputStream(FileInputStream(stagedFile), 256 * 1024).use { stream ->
            fastboot.downloadStream(
                sizeBytes = stagedFile.length(),
                stream = stream,
                chunkIndex = 1,
                chunkCount = 1,
                onProgress = onProgress,
            )
        }

        if (dlResp.status != "OKAY") {
            throw UsbTransportException(
                "Target rejected download with ${dlResp.status}: ${dlResp.payload}",
                fatal = true,
            )
        }

        onProgress(
            TransferProgress(
                phase = "flashing",
                bytesSent = stagedFile.length(),
                totalBytes = stagedFile.length(),
                bytesPerSec = 0L,
                chunkIndex = 1,
                chunkCount = 1,
                detail = "Sending fastboot flash:${plan.targetPartition}",
            ),
        )

        val flashResp = fastboot.flashPartition(plan.targetPartition)
        if (flashResp.status != "OKAY") {
            throw UsbTransportException(
                "Target failed flash:${plan.targetPartition} with ${flashResp.status}: ${flashResp.payload}",
                fatal = true,
            )
        }

        // Clear plan so the same confirmation cannot accidentally re-flash twice
        activePlan = null

        return FlashOutcome(
            success = true,
            targetPartition = plan.targetPartition,
            bytesTransferred = stagedFile.length(),
            fastbootResponseStatus = flashResp.status,
            fastbootResponseMessage = flashResp.payload.ifBlank { "OKAY" },
            verificationSummary = "Target acknowledged download and flash:${plan.targetPartition} with OKAY. Run Verify Flash to re-query partition metadata.",
        )
    }

    fun verifyPostFlash(targetPartition: String): Pair<Boolean, String> {
        val userspace = inspector.detectMode()
        val sizeResp = fastboot.getVar("partition-size:$targetPartition")
        val slotResp = fastboot.getVar("current-slot")
        val responsive = sizeResp.status == "OKAY" || slotResp.status == "OKAY"
        val note = buildString {
            append("Mode=${userspace.first}. ")
            append("partition-size:$targetPartition=${if (sizeResp.status == "OKAY") sizeResp.payload else "FAIL(${sizeResp.payload})"}. ")
            append("current-slot=${if (slotResp.status == "OKAY") slotResp.payload else "unsupported"}. ")
            append("Note: Standard Fastboot protocol does not expose full raw block readback SHA-256 verification.")
        }
        return responsive to note
    }

    private fun formatMiB(bytes: Long): String = String.format("%.1f MiB", bytes / (1024.0 * 1024.0))
}
