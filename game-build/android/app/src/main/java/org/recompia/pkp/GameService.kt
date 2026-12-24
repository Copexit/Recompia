package org.recompia.pkp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the running game alive while the player switches apps. A game in the background was the low-memory killer's first target: at
 * oom_score_adj 700 (cached) with ~6 GB (1 GB resident, 3.4 GB swap, 1.9 GB GPU buffers) lmkd killed the ":game" process 0.2-1.3 s
 * after it left the screen (Snapdragon 8 Gen 3, ApplicationExitInfo LOW_MEMORY). A foreground service in the same process lifts it to
 * the perceptible level. Started by GameActivity while it is on screen (background-start rules allow that), stopped when the game ends;
 * the ":game" process dies with the activity anyway.
 */
class GameService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        runCatching { ServiceCompat.startForeground(this, NOTIFY_ID, notification(), type) }
            .onFailure { Log.w(Paths.TAG, "game service: no foreground start (${it.message}): the game may be closed in the background") }
            .onSuccess { Log.i(Paths.TAG, "game service: foreground while the game runs") }
        return START_NOT_STICKY   // never restarted on its own: a game cannot come back without its activity
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.ui_notify_game_channel), NotificationManager.IMPORTANCE_LOW))
        // back to the game (GameActivity is singleInstance: the running one comes to the front)
        val back = PendingIntent.getActivity(this, 0, Intent(this, GameActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ui_ic_notification)
            .setContentTitle(getString(R.string.ui_notify_game))
            .setContentText(getString(R.string.ui_notify_game_text))
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(back)
            .build()
    }

    companion object {
        private const val CHANNEL = "game"
        private const val NOTIFY_ID = 2

        fun start(ctx: Context) = runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, GameService::class.java)) }
            .onFailure { Log.w(Paths.TAG, "game service: not started (${it.message})") }

        fun stop(ctx: Context) = runCatching { ctx.stopService(Intent(ctx, GameService::class.java)) }
    }
}
