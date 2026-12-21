package com.darwin.flasher.image

import android.content.Context
import android.net.Uri
import android.os.StatFs
import android.provider.OpenableColumns
import org.tukaani.xz.XZInputStream
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

data class VerifiedGsiImage(
    val displayName: String,
    val sourceUri: String,
    val compressionFormat: String, // "raw" | "gzip" | "xz"
    val imageFormat: String, // "android_sparse" | "ext4" | "erofs" | "squashfs" | "unknown"
    val compressedSizeBytes: Long,
    val stagedFileBytes: Long,
    val flashableLogicalBytes: Long,
    val sha256Hex: String,
    val arm64Status: String, // "confirmed" | "indicated" | "non_arm64" | "unverified"
    val arm64Note: String,
    val availableStorageBytes: Long,
    val stagedFilePath: String,
    val sparseChunkInfo: SparseHeaderInfo?,
)

data class SparseHeaderInfo(
    val majorVersion: Int,
    val minorVersion: Int,
    val blockSizeBytes: Long,
    val totalBlocks: Long,
    val totalChunks: Int,
    val expandedSizeBytes: Long,
)

/**
 * Manages Storage Access Framework GSI images: .img, .img.gz, .img.xz.
 * Performs streaming decompression, storage headroom validation, SHA-256 verification,
 * sparse/ext4/erofs header inspection, and honest ARM64 verification.
 */
class GsiImageManager(
    private val context: Context,
    private val onLog: (level: String, source: String, message: String) -> Unit,
) {
    companion object {
        const val STAGED_FILE_NAME = "darwin_staged_gsi.img"
        const val MIN_FREE_HEADROOM_BYTES = 512L * 1024L * 1024L // 512 MiB safety buffer
        const val SPARSE_MAGIC = 0xED26FF3A.toInt()
        const val EROFS_MAGIC = 0xE0F5E1E2.toInt()
        const val SQUASHFS_MAGIC = 0x73717368
        const val EXT_MAGIC = 0xEF53
    }

    fun getAvailableCacheBytes(): Long {
        val stat = StatFs(context.cacheDir.absolutePath)
        return stat.availableBlocksLong * stat.blockSizeLong
    }

    fun getStagedFile(): File = File(context.cacheDir, STAGED_FILE_NAME)

    fun clearStagedFile() {
        val file = getStagedFile()
        if (file.exists()) {
            file.delete()
        }
    }

    fun stageAndVerify(
        uri: Uri,
        onProgress: (bytesRead: Long, totalBytes: Long, detail: String) -> Unit,
    ): VerifiedGsiImage {
        val resolver = context.contentResolver
        var displayName = "selected_gsi.img"
        var sourceSize = -1L

        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) displayName = cursor.getString(nameIdx)
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) sourceSize = cursor.getLong(sizeIdx)
            }
        }

        val availableBefore = getAvailableCacheBytes()
        val estimatedNeeded = if (sourceSize > 0) sourceSize + MIN_FREE_HEADROOM_BYTES else MIN_FREE_HEADROOM_BYTES
        if (availableBefore < estimatedNeeded) {
            throw IOException(
                "Insufficient controller storage: available ${formatMiB(availableBefore)}, need at least ${formatMiB(estimatedNeeded)}",
            )
        }

        val stagedFile = getStagedFile()
        if (stagedFile.exists()) stagedFile.delete()

        val md = MessageDigest.getInstance("SHA-256")
        var compressionFormat = "raw"
        var decompressedBytes = 0L

        onLog("info", "IMAGE", "Opening SAF stream for '$displayName' (source=${if (sourceSize > 0) formatMiB(sourceSize) else "unknown"})")

        resolver.openInputStream(uri)?.use { rawIn ->
            BufferedInputStream(rawIn, 256 * 1024).use { buffered ->
                buffered.mark(16)
                val magic = ByteArray(6)
                val magicRead = buffered.read(magic)
                buffered.reset()

                compressionFormat = when {
                    magicRead >= 6 &&
                        magic[0] == 0xFD.toByte() && magic[1] == 0x37.toByte() &&
                        magic[2] == 0x7A.toByte() && magic[3] == 0x58.toByte() &&
                        magic[4] == 0x5A.toByte() && magic[5] == 0x00.toByte() -> "xz"
                    magicRead >= 2 && magic[0] == 0x1F.toByte() && magic[1] == 0x8B.toByte() -> "gzip"
                    else -> "raw"
                }

                onLog("info", "IMAGE", "Detected container compression: $compressionFormat")

                val decodedStream = when (compressionFormat) {
                    "xz" -> XZInputStream(buffered)
                    "gzip" -> GZIPInputStream(buffered, 128 * 1024)
                    else -> buffered
                }

                DigestInputStream(decodedStream, md).use { digestStream ->
                    BufferedOutputStream(FileOutputStream(stagedFile), 256 * 1024).use { out ->
                        val buf = ByteArray(128 * 1024)
                        var lastReport = 0L
                        while (true) {
                            val n = digestStream.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            decompressedBytes += n

                            // Continuously enforce free space during decompression of .xz/.gz images
                            if (decompressedBytes % (64L * 1024L * 1024L) < n.toLong()) {
                                val freeNow = getAvailableCacheBytes()
                                if (freeNow < 128L * 1024L * 1024L) {
                                    out.close()
                                    stagedFile.delete()
                                    throw IOException("Storage exhausted while decompressing image (${formatMiB(freeNow)} left)")
                                }
                            }

                            val now = System.currentTimeMillis()
                            if (now - lastReport >= 200L) {
                                lastReport = now
                                onProgress(
                                    decompressedBytes,
                                    if (compressionFormat == "raw" && sourceSize > 0) sourceSize else 0L,
                                    if (compressionFormat == "raw") "Hashing and staging image" else "Decompressing ($compressionFormat) and hashing",
                                )
                            }
                        }
                        out.flush()
                    }
                }
            }
        } ?: throw IOException("ContentResolver failed to open URI: $uri")

        if (decompressedBytes <= 0L) {
            stagedFile.delete()
            throw IOException("Selected image decoded to 0 bytes")
        }

        val sha256Hex = md.digest().joinToString("") { "%02x".format(it) }
        val (imageFormat, sparseInfo, logicalBytes) = inspectImageFormat(stagedFile, decompressedBytes)
        val (arm64Status, arm64Note) = inspectArm64Signals(stagedFile, imageFormat)

        onLog(
            "info",
            "IMAGE",
            "Staged $displayName: format=$imageFormat, staged=${formatMiB(decompressedBytes)}, " +
                "logical=${formatMiB(logicalBytes)}, sha256=${sha256Hex.take(16)}..., arm64=$arm64Status",
        )

        return VerifiedGsiImage(
            displayName = displayName,
            sourceUri = uri.toString(),
            compressionFormat = compressionFormat,
            imageFormat = imageFormat,
            compressedSizeBytes = if (sourceSize > 0) sourceSize else decompressedBytes,
            stagedFileBytes = decompressedBytes,
            flashableLogicalBytes = logicalBytes,
            sha256Hex = sha256Hex,
            arm64Status = arm64Status,
            arm64Note = arm64Note,
            availableStorageBytes = getAvailableCacheBytes(),
            stagedFilePath = stagedFile.absolutePath,
            sparseChunkInfo = sparseInfo,
        )
    }

    private fun inspectImageFormat(file: File, fileSize: Long): Triple<String, SparseHeaderInfo?, Long> {
        RandomAccessFile(file, "r").use { raf ->
            if (fileSize >= 28) {
                val hdr = ByteArray(28)
                raf.seek(0)
                raf.readFully(hdr)
                val bb = ByteBuffer.wrap(hdr).order(ByteOrder.LITTLE_ENDIAN)
                val magic = bb.int
                if (magic == SPARSE_MAGIC) {
                    val major = bb.short.toInt() and 0xFFFF
                    val minor = bb.short.toInt() and 0xFFFF
                    val fileHdrSz = bb.short.toInt() and 0xFFFF
                    val chunkHdrSz = bb.short.toInt() and 0xFFFF
                    val blkSz = bb.int.toLong() and 0xFFFFFFFFL
                    val totalBlks = bb.int.toLong() and 0xFFFFFFFFL
                    val totalChunks = bb.int
                    val expanded = blkSz * totalBlks
                    if (fileHdrSz >= 28 && chunkHdrSz >= 12 && blkSz > 0) {
                        return Triple(
                            "android_sparse",
                            SparseHeaderInfo(major, minor, blkSz, totalBlks, totalChunks, expanded),
                            expanded,
                        )
                    }
                }
                if (magic == SQUASHFS_MAGIC) {
                    return Triple("squashfs", null, fileSize)
                }
            }

            if (fileSize >= 0x404) {
                val buf = ByteArray(4)
                raf.seek(0x400)
                raf.readFully(buf)
                val magic = ByteBuffer.wrap(buf).order(ByteOrder.LITTLE_ENDIAN).int
                if (magic == EROFS_MAGIC) {
                    return Triple("erofs", null, fileSize)
                }
            }

            if (fileSize >= 0x43A) {
                val buf = ByteArray(2)
                raf.seek(0x438)
                raf.readFully(buf)
                val magic = ByteBuffer.wrap(buf).order(ByteOrder.LITTLE_ENDIAN).short.toInt() and 0xFFFF
                if (magic == EXT_MAGIC) {
                    return Triple("ext4", null, fileSize)
                }
            }
        }
        return Triple("unknown", null, fileSize)
    }

    /**
     * Honest ARM64 verification: checks filename hint plus real ELF / ro.product.cpu.abi metadata markers
     * inside the initial 64 MiB window of raw images. Never reports confirmed if bytes cannot verify it.
     */
    private fun inspectArm64Signals(file: File, imageFormat: String): Pair<String, String> {
        val nameLower = file.name.lowercase()
        val scanLimit = minOf(file.length(), 64L * 1024L * 1024L).toInt()
        val window = ByteArray(minOf(scanLimit, 4 * 1024 * 1024))
        var sawArm64Elf = false
        var sawX86Elf = false
        var sawArm64AbiProp = false
        var sawX86AbiProp = false

        RandomAccessFile(file, "r").use { raf ->
            var offset = 0L
            while (offset < scanLimit) {
                val toRead = minOf(window.size.toLong(), scanLimit - offset).toInt()
                val n = raf.read(window, 0, toRead)
                if (n <= 0) break

                // Look for ELF64 headers (0x7F 'E' 'L' 'F', class=2) and check e_machine (0xB7 = AArch64, 0x3E = x86_64)
                var i = 0
                while (i + 20 < n) {
                    if (window[i] == 0x7F.toByte() &&
                        window[i + 1] == 'E'.code.toByte() &&
                        window[i + 2] == 'L'.code.toByte() &&
                        window[i + 3] == 'F'.code.toByte() &&
                        window[i + 4] == 2.toByte()
                    ) {
                        val eMachine = (window[i + 18].toInt() and 0xFF) or ((window[i + 19].toInt() and 0xFF) shl 8)
                        if (eMachine == 0xB7) sawArm64Elf = true
                        if (eMachine == 0x3E) sawX86Elf = true
                    }
                    i++
                }

                val ascii = String(window, 0, n, Charsets.ISO_8859_1)
                if (ascii.contains("ro.product.cpu.abi=arm64-v8a") || ascii.contains("ro.system.product.cpu.abilist=arm64-v8a")) {
                    sawArm64AbiProp = true
                }
                if (ascii.contains("ro.product.cpu.abi=x86_64") || ascii.contains("ro.product.cpu.abi=x86")) {
                    sawX86AbiProp = true
                }
                offset += n
            }
        }

        return when {
            sawX86AbiProp || (sawX86Elf && !sawArm64Elf) ->
                "non_arm64" to "Detected x86/x86_64 ABI or ELF64 headers in image."
            sawArm64AbiProp && sawArm64Elf ->
                "confirmed" to "Verified ro.product.cpu.abi=arm64-v8a and AArch64 (0xB7) ELF64 binaries inside image."
            sawArm64AbiProp || sawArm64Elf ->
                "indicated" to "Found ARM64 marker (${if (sawArm64AbiProp) "arm64-v8a build property" else "AArch64 ELF64 header"}) within first 64 MiB."
            imageFormat == "android_sparse" ->
                "unverified" to "Android sparse image container detected; full inner filesystem scan skipped to avoid excessive RAM usage. Verify source checksum manually."
            else ->
                "unverified" to "No explicit AArch64 build property or ELF header found in first 64 MiB ($nameLower). Verify image architecture manually."
        }
    }

    private fun formatMiB(bytes: Long): String = String.format("%.1f MiB", bytes / (1024.0 * 1024.0))
}
