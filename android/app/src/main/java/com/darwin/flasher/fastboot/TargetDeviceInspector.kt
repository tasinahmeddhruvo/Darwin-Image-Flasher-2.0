package com.darwin.flasher.fastboot

import java.util.Locale

data class PartitionEntry(
    val name: String,
    val sizeBytes: Long?,
    val type: String?,
    val isLogical: Boolean?,
    val hasSlot: Boolean?,
)

data class TargetDeviceInfo(
    val mode: String, // "BOOTLOADER" | "FASTBOOTD" | "UNKNOWN"
    val isUserspace: Boolean?,
    val product: String?,
    val model: String?,
    val bootloaderVersion: String?,
    val unlocked: String?, // "yes" | "no" | "unknown"
    val currentSlot: String?, // "a" | "b" | null
    val slotCount: Int?,
    val hasSlots: Boolean?,
    val dynamicPartitions: Boolean?,
    val superPartitionName: String?,
    val fastbootdAvailable: String, // "active" | "likely" | "unknown"
    val maxDownloadSizeBytes: Long?,
    val partitions: List<PartitionEntry>,
    val variables: Map<String, String>,
)

/**
 * Inspects a real connected Fastboot/Fastbootd target using actual getvar queries.
 * Does not assume every bootloader implements every variable or supports getvar:all cleanly.
 */
class TargetDeviceInspector(
    private val fastboot: FastbootEngine,
) {
    private fun queryOptional(key: String): String? {
        val resp = try {
            fastboot.getVar(key)
        } catch (_: Exception) {
            return null
        }
        return if (resp.status == "OKAY" && resp.payload.isNotBlank()) {
            resp.payload.trim()
        } else {
            null
        }
    }

    private fun parseHexOrDecimalBytes(raw: String?): Long? {
        if (raw.isNullOrBlank()) return null
        val cleaned = raw.trim().lowercase(Locale.US)
        return try {
            if (cleaned.startsWith("0x")) {
                cleaned.removePrefix("0x").toLong(16)
            } else {
                cleaned.toLongOrNull() ?: cleaned.toLong(16)
            }
        } catch (_: NumberFormatException) {
            null
        }
    }

    private fun parseBoolean(raw: String?): Boolean? = when (raw?.trim()?.lowercase(Locale.US)) {
        "yes", "true", "1" -> true
        "no", "false", "0" -> false
        else -> null
    }

    fun detectMode(): Pair<String, Boolean?> {
        val userspaceRaw = queryOptional("is-userspace")
        val isUserspace = parseBoolean(userspaceRaw)
        val mode = when (isUserspace) {
            true -> "FASTBOOTD"
            false -> "BOOTLOADER"
            null -> "UNKNOWN"
        }
        return mode to isUserspace
    }

    fun readFullDeviceInfo(): TargetDeviceInfo {
        val allVars = try {
            fastboot.getAllVars()
        } catch (_: Exception) {
            emptyMap()
        }

        val merged = LinkedHashMap<String, String>()
        merged.putAll(allVars)

        val directKeys = listOf(
            "product",
            "hw-revision",
            "model",
            "version-bootloader",
            "unlocked",
            "secure",
            "is-userspace",
            "current-slot",
            "slot-count",
            "has-slot:system",
            "super-partition-name",
            "max-download-size",
            "partition-size:system",
            "partition-size:system_a",
            "partition-size:system_b",
            "partition-size:super",
            "partition-type:system",
            "partition-type:system_a",
            "partition-type:system_b",
            "is-logical:system",
            "is-logical:system_a",
            "is-logical:system_b",
        )

        for (key in directKeys) {
            if (!merged.containsKey(key)) {
                val value = queryOptional(key)
                if (value != null) {
                    merged[key] = value
                }
            }
        }

        val isUserspace = parseBoolean(merged["is-userspace"])
        val mode = when (isUserspace) {
            true -> "FASTBOOTD"
            false -> "BOOTLOADER"
            null -> "UNKNOWN"
        }

        val unlockedRaw = merged["unlocked"]?.lowercase(Locale.US)
        val unlocked = when (unlockedRaw) {
            "yes", "true", "1" -> "yes"
            "no", "false", "0" -> "no"
            else -> {
                when (merged["secure"]?.lowercase(Locale.US)) {
                    "no" -> "yes"
                    else -> "unknown"
                }
            }
        }

        val currentSlot = merged["current-slot"]?.trim()?.lowercase(Locale.US)?.takeIf { it == "a" || it == "b" }
        val slotCount = merged["slot-count"]?.toIntOrNull()
        val hasSlotSystem = parseBoolean(merged["has-slot:system"])
        val hasSlots = when {
            hasSlotSystem != null -> hasSlotSystem
            slotCount != null -> slotCount >= 2
            currentSlot != null -> true
            merged.containsKey("partition-size:system_a") || merged.containsKey("partition-size:system_b") -> true
            else -> null
        }

        val superName = merged["super-partition-name"]?.takeIf { it.isNotBlank() }
        val anyLogical = merged.entries.any { (k, v) -> k.startsWith("is-logical:") && parseBoolean(v) == true }
        val dynamicPartitions = when {
            superName != null -> true
            merged.containsKey("partition-size:super") -> true
            anyLogical -> true
            else -> null
        }

        val fastbootdAvailable = when {
            isUserspace == true -> "active"
            dynamicPartitions == true -> "likely"
            else -> "unknown"
        }

        val partitions = extractPartitions(merged)

        return TargetDeviceInfo(
            mode = mode,
            isUserspace = isUserspace,
            product = merged["product"],
            model = merged["model"] ?: merged["hw-revision"],
            bootloaderVersion = merged["version-bootloader"],
            unlocked = unlocked,
            currentSlot = currentSlot,
            slotCount = slotCount,
            hasSlots = hasSlots,
            dynamicPartitions = dynamicPartitions,
            superPartitionName = superName,
            fastbootdAvailable = fastbootdAvailable,
            maxDownloadSizeBytes = parseHexOrDecimalBytes(merged["max-download-size"]),
            partitions = partitions,
            variables = merged,
        )
    }

    fun scanPartitions(): List<PartitionEntry> {
        val allVars = try {
            fastboot.getAllVars()
        } catch (_: Exception) {
            emptyMap()
        }
        val merged = LinkedHashMap<String, String>()
        merged.putAll(allVars)

        val candidates = listOf("system", "system_a", "system_b", "super", "product", "product_a", "product_b", "vendor", "vendor_a", "vendor_b", "vbmeta", "vbmeta_a", "vbmeta_b", "boot", "boot_a", "boot_b")
        for (name in candidates) {
            if (!merged.containsKey("partition-size:$name")) {
                queryOptional("partition-size:$name")?.let { merged["partition-size:$name"] = it }
            }
            if (!merged.containsKey("is-logical:$name")) {
                queryOptional("is-logical:$name")?.let { merged["is-logical:$name"] = it }
            }
        }
        return extractPartitions(merged)
    }

    private fun extractPartitions(vars: Map<String, String>): List<PartitionEntry> {
        val names = linkedSetOf<String>()
        for (key in vars.keys) {
            when {
                key.startsWith("partition-size:") -> names.add(key.removePrefix("partition-size:"))
                key.startsWith("partition-type:") -> names.add(key.removePrefix("partition-type:"))
                key.startsWith("is-logical:") -> names.add(key.removePrefix("is-logical:"))
            }
        }
        return names.filter { it.isNotBlank() }.sorted().map { name ->
            PartitionEntry(
                name = name,
                sizeBytes = parseHexOrDecimalBytes(vars["partition-size:$name"]),
                type = vars["partition-type:$name"],
                isLogical = parseBoolean(vars["is-logical:$name"]),
                hasSlot = parseBoolean(vars["has-slot:$name"]),
            )
        }
    }
}
