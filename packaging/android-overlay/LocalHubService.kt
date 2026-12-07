package PACKAGE_NAME

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder

/// 本地中心前台服务：客户端内嵌推送服务运行期间的保活通知。
class LocalHubService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundWithNotice()
        return START_STICKY
    }

    private fun startForegroundWithNotice() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "本地推送中心", NotificationManager.IMPORTANCE_LOW))
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        builder.setContentTitle("PushHub 本地中心运行中")
            .setContentText("本机推送服务已启动，仅监听 127.0.0.1")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setOngoing(true)
        startForeground(NOTIFICATION_ID, builder.build())
    }

    companion object {
        private const val CHANNEL_ID = "pushhub_local_hub"
        private const val NOTIFICATION_ID = 1
    }
}
