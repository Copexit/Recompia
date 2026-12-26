// SPDX-License-Identifier: GPL-3.0-or-later
package org.recompia.pkp

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.media.ExifInterface
import android.net.Uri
import android.provider.MediaStore
import android.util.Log
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** A photo taken with the game's camera, as the phone's gallery keeps it. */
data class Photo(val uri: Uri, val id: Long, val takenMs: Long, val width: Int, val height: Int)

/**
 * The player's photos in the phone's gallery (Pictures/Recompia), written and read through MediaStore: an app's own pictures need no
 * permission there. Nothing is kept beside them: the gallery is the only list, so a photo deleted in another app is gone here too.
 */
object PhotoStore {
    const val FOLDER = "Pictures/Recompia/"
    private const val QUALITY = 95
    private val collection: Uri get() = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)

    fun uri(id: Long): Uri = ContentUris.withAppendedId(collection, id)

    fun fileName(takenMs: Long, zone: ZoneId = ZoneId.systemDefault()): String =
        "Recompia_" + stamp("yyyyMMdd_HHmmss_SSS", takenMs, zone) + ".jpg"

    private fun stamp(pattern: String, ms: Long, zone: ZoneId) =
        DateTimeFormatter.ofPattern(pattern, Locale.ROOT).withZone(zone).format(Instant.ofEpochMilli(ms))

    /** Newest first, one list per day of [zone]. */
    fun <T> byDay(photos: List<T>, zone: ZoneId = ZoneId.systemDefault(), taken: (T) -> Long): List<Pair<LocalDate, List<T>>> =
        photos.sortedByDescending(taken).groupBy { Instant.ofEpochMilli(taken(it)).atZone(zone).toLocalDate() }.toList()

    /** Writes [picture] as a JPEG. Other apps see it only once it is complete (IS_PENDING); a failure leaves nothing and throws. */
    fun publish(ctx: Context, picture: Bitmap, takenMs: Long): Uri {
        val cr = ctx.contentResolver
        val uri = cr.insert(collection, ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName(takenMs))
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            put(MediaStore.Images.Media.RELATIVE_PATH, FOLDER)
            put(MediaStore.Images.Media.DATE_TAKEN, takenMs)
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }) ?: throw IOException("the gallery took no new picture")
        try {
            (cr.openOutputStream(uri, "w") ?: throw IOException("no output")).use {
                if (!picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it)) throw IOException("the picture could not be written")
            }
            // the gallery reads the date from the file: without it a scan would replace DATE_TAKEN with nothing. The picture is fine without.
            runCatching {
                cr.openFileDescriptor(uri, "rw")!!.use { fd ->
                    val zone = ZoneId.systemDefault()
                    ExifInterface(fd.fileDescriptor).apply {
                        val t = stamp("yyyy:MM:dd HH:mm:ss", takenMs, zone)
                        setAttribute(ExifInterface.TAG_DATETIME, t)
                        setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, t)
                        setAttribute(ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, stamp("SSS", takenMs, zone))
                        setAttribute(ExifInterface.TAG_OFFSET_TIME_ORIGINAL, stamp("xxx", takenMs, zone))
                        setAttribute(ExifInterface.TAG_SOFTWARE, "Recompia")
                        saveAttributes()
                    }
                }
            }.onFailure { Log.w(Paths.TAG, "photo: no date in the file", it) }
            if (cr.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null) != 1)
                throw IOException("the picture could not be finished")
            return uri
        } catch (e: Throwable) {
            runCatching { cr.delete(uri, null, null) }
            throw e
        }
    }

    /** Every finished photo in the folder, newest first. Reads a database: not for the UI thread. */
    fun list(ctx: Context): List<Photo> {
        val c = MediaStore.Images.Media.DATE_TAKEN
        val columns = arrayOf(MediaStore.Images.Media._ID, c, MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.WIDTH, MediaStore.Images.Media.HEIGHT)
        return runCatching {
            ctx.contentResolver.query(collection, columns, "${MediaStore.Images.Media.RELATIVE_PATH} = ?", arrayOf(FOLDER), null)?.use { q ->
                buildList {
                    while (q.moveToNext()) {
                        val id = q.getLong(0)
                        val taken = q.getLong(1).takeIf { it > 0 } ?: (q.getLong(2) * 1000)
                        add(Photo(uri(id), id, taken, q.getInt(3), q.getInt(4)))
                    }
                }.sortedByDescending { it.takenMs }
            }
        }.onFailure { Log.w(Paths.TAG, "photos: the gallery could not be read", it) }.getOrNull().orEmpty()
    }
}
