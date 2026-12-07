package blue.bluehair.naiblue.transfer

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException

/**
 * Streams app-scoped generated images from Android's Tauri `$APPDATA` (`Context.dataDir`)
 * into public `Pictures/NAI Blue` via MediaStore (API 29+ permission-free atomic `IS_PENDING`
 * writes), enforcing blocked internal directories, image extension + magic-byte checks,
 * clean non-nesting duplicate numbering ("name (2).png"), and in-place MediaStore rename.
 */
object GalleryExporter {
    private const val BUFFER_BYTES = 64 * 1024
    private const val ROOT_ALBUM = "NAI Blue"
    private const val MAX_FILENAME_UTF8_BYTES = 180
    private val DUPLICATE_SUFFIX_RE = Regex(""" \(([2-9]|[1-9]\d{1,2})\)$""")
    private val FORBIDDEN_FILENAME_CHARS = setOf(':', '*', '?', '"', '<', '>', '|')
    private val BLOCKED_APPDATA_ROOTS = setOf(
        "shared_prefs",
        "databases",
        "cache",
        "code_cache",
        "app_webview",
        "no_backup",
        "lib",
        "oat",
        "backups",
        "logs",
        "spool",
    )

    data class ExportItemInput(
        val relativePath: String,
        val albumSubdir: String?,
        val displayName: String,
        val mimeType: String,
    )

    fun exportBatch(context: Context, items: List<ExportItemInput>): JSObject {
        val appDataRoot = resolveAppDataRoot(context)
        val exported = JSArray()
        val failed = JSArray()

        for (item in items) {
            try {
                val sourceFile = resolveSafeSourceFile(appDataRoot, item.relativePath)
                verifyImageMagicBytes(sourceFile)
                val safeSubdir = sanitizeAlbumSubdir(item.albumSubdir)
                val safeDisplayName = validateFilename(item.displayName)
                val mimeType = validateMimeType(item.mimeType)

                val record = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    exportViaMediaStoreQ(context, sourceFile, item.relativePath, safeSubdir, safeDisplayName, mimeType)
                } else {
                    exportViaLegacyPicturesDir(context, sourceFile, item.relativePath, safeSubdir, safeDisplayName, mimeType)
                }
                exported.put(record)
            } catch (_: IllegalArgumentException) {
                failed.put(failedJson(item, "E_EXPORT_INVALID"))
            } catch (_: SecurityException) {
                failed.put(failedJson(item, "E_EXPORT_PERMISSION"))
            } catch (ex: IOException) {
                val msg = ex.message.orEmpty().lowercase()
                val code = if (msg.contains("enospc") || msg.contains("no space")) {
                    "E_EXPORT_DISK_FULL"
                } else {
                    "E_EXPORT_IO"
                }
                failed.put(failedJson(item, code))
            } catch (_: RuntimeException) {
                failed.put(failedJson(item, "E_EXPORT_FAILED"))
            }
        }

        return JSObject().apply {
            put("exported", exported)
            put("failed", failed)
        }
    }

    fun renameExported(context: Context, mediaUri: String, newDisplayName: String): JSObject {
        if (!isSafeMediaImageUri(mediaUri)) {
            throw IllegalArgumentException("Invalid MediaStore image URI")
        }
        val cleanName = validateFilename(newDisplayName)
        val uri = Uri.parse(mediaUri)
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, cleanName)
        }
        val updated = context.contentResolver.update(uri, values, null, null)
        val actualName = if (updated > 0) {
            queryDisplayNameByUri(context, uri) ?: cleanName
        } else {
            cleanName
        }
        return JSObject().apply {
            put("mediaUri", mediaUri)
            put("savedDisplayName", actualName)
            put("renamed", updated > 0)
        }
    }

    private fun resolveAppDataRoot(context: Context): File {
        // Matches Tauri Android PathPlugin.getDataDir() (`$APPDATA`).
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            context.dataDir.canonicalFile
        } else {
            File(context.applicationInfo.dataDir).canonicalFile
        }
    }

    private fun queryDisplayNameByUri(context: Context, uri: Uri): String? {
        return context.contentResolver.query(
            uri,
            arrayOf(MediaStore.Images.Media.DISPLAY_NAME),
            null,
            null,
            null,
        )?.use { cursor ->
            val col = cursor.getColumnIndex(MediaStore.Images.Media.DISPLAY_NAME)
            if (col >= 0 && cursor.moveToFirst()) cursor.getString(col) else null
        }
    }

    private fun exportViaMediaStoreQ(
        context: Context,
        sourceFile: File,
        relativePath: String,
        albumSubdir: String?,
        displayName: String,
        mimeType: String,
    ): JSObject {
        val resolver = context.contentResolver
        val relativeAlbum = if (albumSubdir.isNullOrEmpty()) {
            "${Environment.DIRECTORY_PICTURES}/$ROOT_ALBUM/"
        } else {
            "${Environment.DIRECTORY_PICTURES}/$ROOT_ALBUM/$albumSubdir/"
        }

        val existingNames = queryExistingNamesQ(context, relativeAlbum)
        val (targetName, predictedDuplicate) = pickUniqueDisplayName(displayName, existingNames)

        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, targetName)
            put(MediaStore.Images.Media.MIME_TYPE, mimeType)
            put(MediaStore.Images.Media.RELATIVE_PATH, relativeAlbum)
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }

        val insertedUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("MediaStore insert returned null")

        try {
            resolver.openOutputStream(insertedUri, "w")?.use { out ->
                FileInputStream(sourceFile).use { input ->
                    val buffer = ByteArray(BUFFER_BYTES)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                    }
                    out.flush()
                }
            } ?: throw IOException("Failed to open MediaStore output stream")

            val publish = ContentValues().apply {
                put(MediaStore.Images.Media.IS_PENDING, 0)
            }
            resolver.update(insertedUri, publish, null, null)
        } catch (ex: Exception) {
            runCatching { resolver.delete(insertedUri, null, null) }
            throw ex
        }

        // Read back the actual saved DISPLAY_NAME in case MediaStore auto-disambiguated
        // against a file owned by another app or previous installation.
        val actualSavedName = queryDisplayNameByUri(context, insertedUri) ?: targetName
        val wasDuplicate = predictedDuplicate || !actualSavedName.equals(displayName, ignoreCase = true)

        return JSObject().apply {
            put("relativePath", relativePath)
            put("originalDisplayName", displayName)
            put("savedDisplayName", actualSavedName)
            put("albumPath", relativeAlbum.trimEnd('/'))
            put("mediaUri", insertedUri.toString())
            put("wasDuplicate", wasDuplicate)
        }
    }

    @Suppress("DEPRECATION")
    private fun exportViaLegacyPicturesDir(
        context: Context,
        sourceFile: File,
        relativePath: String,
        albumSubdir: String?,
        displayName: String,
        mimeType: String,
    ): JSObject {
        val picturesRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
        val albumDir = if (albumSubdir.isNullOrEmpty()) {
            File(picturesRoot, ROOT_ALBUM)
        } else {
            File(File(picturesRoot, ROOT_ALBUM), albumSubdir)
        }
        if (!albumDir.exists() && !albumDir.mkdirs()) {
            throw IOException("Could not create gallery album directory")
        }
        val existingNames = albumDir.list()?.toSet().orEmpty()
        val (targetName, wasDuplicate) = pickUniqueDisplayName(displayName, existingNames)
        val destFile = File(albumDir, targetName)
        FileInputStream(sourceFile).use { input ->
            FileOutputStream(destFile).use { out ->
                val buffer = ByteArray(BUFFER_BYTES)
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    out.write(buffer, 0, read)
                }
                out.flush()
            }
        }
        MediaScannerConnection.scanFile(context, arrayOf(destFile.absolutePath), arrayOf(mimeType), null)
        val albumPath = if (albumSubdir.isNullOrEmpty()) {
            "Pictures/$ROOT_ALBUM"
        } else {
            "Pictures/$ROOT_ALBUM/$albumSubdir"
        }
        return JSObject().apply {
            put("relativePath", relativePath)
            put("originalDisplayName", displayName)
            put("savedDisplayName", targetName)
            put("albumPath", albumPath)
            put("mediaUri", org.json.JSONObject.NULL)
            put("wasDuplicate", wasDuplicate)
        }
    }

    private fun queryExistingNamesQ(context: Context, relativeAlbum: String): Set<String> {
        val names = HashSet<String>()
        val projection = arrayOf(MediaStore.Images.Media.DISPLAY_NAME)
        val trimmed = relativeAlbum.trimEnd('/')
        val selection = "${MediaStore.Images.Media.RELATIVE_PATH} = ? OR ${MediaStore.Images.Media.RELATIVE_PATH} = ?"
        val selectionArgs = arrayOf(relativeAlbum, trimmed)
        context.contentResolver.query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            projection,
            selection,
            selectionArgs,
            null,
        )?.use { cursor ->
            val col = cursor.getColumnIndex(MediaStore.Images.Media.DISPLAY_NAME)
            if (col >= 0) {
                while (cursor.moveToNext()) {
                    cursor.getString(col)?.let { names.add(it) }
                }
            }
        }
        return names
    }

    /**
     * Produces clean, non-nesting numbered names: "shot.png" -> "shot (2).png" -> "shot (3).png",
     * never "shot (2) (2).png", while preserving 4-digit parenthesized numbers like "trip (2024).png".
     */
    internal fun pickUniqueDisplayName(requested: String, existingNames: Set<String>): Pair<String, Boolean> {
        if (!existingNames.any { it.equals(requested, ignoreCase = true) }) {
            return requested to false
        }
        val dot = requested.lastIndexOf('.')
        val rawStem = if (dot > 0) requested.substring(0, dot) else requested
        val ext = if (dot > 0) requested.substring(dot) else ""
        val cleanStem = rawStem.replace(DUPLICATE_SUFFIX_RE, "").trimEnd()
        var counter = 2
        while (counter < 10_000) {
            val candidate = "$cleanStem ($counter)$ext"
            if (!existingNames.any { it.equals(candidate, ignoreCase = true) }) {
                return candidate to true
            }
            counter += 1
        }
        throw IOException("Exhausted duplicate filename slots")
    }

    private fun resolveSafeSourceFile(appDataRoot: File, relativePath: String): File {
        if (relativePath.isEmpty() || relativePath.startsWith('/') || relativePath.contains('\\') ||
            relativePath.contains("://") || relativePath.any { it.code < 0x20 || it.code == 0x7F }
        ) {
            throw IllegalArgumentException("Invalid relative source path")
        }
        val segments = relativePath.split('/')
        if (segments.isEmpty() || segments.any { it.isEmpty() || it == "." || it == ".." || it.startsWith('.') }) {
            throw IllegalArgumentException("Invalid relative source path segment")
        }
        if (segments[0].lowercase() in BLOCKED_APPDATA_ROOTS) {
            throw IllegalArgumentException("Source directory is not exportable")
        }
        if (!hasAllowedImageExtension(segments.last())) {
            throw IllegalArgumentException("Source file must have an image extension")
        }
        val candidate = File(appDataRoot, relativePath).canonicalFile
        val rootPath = appDataRoot.path.trimEnd(File.separatorChar) + File.separatorChar
        if (!candidate.path.startsWith(rootPath) || !candidate.isFile) {
            throw IllegalArgumentException("Source file outside app data directory")
        }
        return candidate
    }

    /** Verifies PNG, JPEG, or WebP magic bytes so non-image app data can never be copied to public Pictures. */
    private fun verifyImageMagicBytes(file: File) {
        val header = ByteArray(12)
        val bytesRead = FileInputStream(file).use { it.read(header) }
        val isPng = bytesRead >= 8 &&
            header[0] == 0x89.toByte() && header[1] == 0x50.toByte() &&
            header[2] == 0x4E.toByte() && header[3] == 0x47.toByte() &&
            header[4] == 0x0D.toByte() && header[5] == 0x0A.toByte() &&
            header[6] == 0x1A.toByte() && header[7] == 0x0A.toByte()
        val isJpeg = bytesRead >= 3 &&
            header[0] == 0xFF.toByte() && header[1] == 0xD8.toByte() && header[2] == 0xFF.toByte()
        val isWebp = bytesRead >= 12 &&
            header[0] == 0x52.toByte() && header[1] == 0x49.toByte() &&
            header[2] == 0x46.toByte() && header[3] == 0x46.toByte() &&
            header[8] == 0x57.toByte() && header[9] == 0x45.toByte() &&
            header[10] == 0x42.toByte() && header[11] == 0x50.toByte()
        if (!isPng && !isJpeg && !isWebp) {
            throw IllegalArgumentException("Source file is not a supported image")
        }
    }

    private fun sanitizeAlbumSubdir(subdir: String?): String? {
        if (subdir.isNullOrBlank()) return null
        if (subdir.toByteArray(Charsets.UTF_8).size > 120 ||
            subdir.startsWith('/') || subdir.endsWith('/') || subdir.contains('\\') || subdir.contains(':') ||
            subdir.any { it.code < 0x20 || it.code == 0x7F }
        ) {
            throw IllegalArgumentException("Invalid album subdir")
        }
        val segments = subdir.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." || it.startsWith('.') }) {
            throw IllegalArgumentException("Invalid album subdir segment")
        }
        return segments.joinToString("/")
    }

    private fun validateFilename(name: String): String {
        if (name.isEmpty() || name.toByteArray(Charsets.UTF_8).size > MAX_FILENAME_UTF8_BYTES ||
            name.startsWith('.') || name.contains('/') || name.contains('\\') || name.contains("..") ||
            name.any { it in FORBIDDEN_FILENAME_CHARS || it.code < 0x20 || it.code == 0x7F }
        ) {
            throw IllegalArgumentException("Invalid gallery filename")
        }
        if (!hasAllowedImageExtension(name)) {
            throw IllegalArgumentException("Unsupported image extension")
        }
        return name
    }

    private fun hasAllowedImageExtension(name: String): Boolean {
        val lower = name.lowercase()
        return lower.endsWith(".png") || lower.endsWith(".webp") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
    }

    private fun validateMimeType(mime: String): String {
        if (mime != "image/png" && mime != "image/webp" && mime != "image/jpeg") {
            throw IllegalArgumentException("Unsupported MIME type")
        }
        return mime
    }

    private fun isSafeMediaImageUri(uri: String): Boolean {
        val prefix = "content://media/external/images/media/"
        if (!uri.startsWith(prefix)) return false
        val idPart = uri.removePrefix(prefix)
        return idPart.isNotEmpty() && idPart.length <= 24 && idPart.all { it.isDigit() }
    }

    private fun failedJson(item: ExportItemInput, code: String): JSObject = JSObject().apply {
        put("relativePath", item.relativePath)
        put("displayName", item.displayName)
        put("code", code)
    }
}
