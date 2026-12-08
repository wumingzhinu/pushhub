package PACKAGE_NAME

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/// PushHub 主 Activity：注册 pushhub/local_hub 通道，用于本地中心前台服务通知。
class MainActivity : FlutterActivity() {
    // Android 13+ 通知权限异步申请的挂起回调（onRequestPermissionsResult 里回填）
    private var pendingNotifyResult: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "pushhub/notify")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "showNotification" -> {
                        // 弹系统通知（点击打开 App）；权限不足时返回 false 由 Dart 侧跳过
                        val title = call.argument<String>("title") ?: "推送通知"
                        val body = call.argument<String>("body") ?: ""
                        result.success(showPushNotification(title, body))
                    }
                    "areNotificationsEnabled" -> {
                        if (Build.VERSION.SDK_INT >= 33) {
                            result.success(checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED)
                        } else {
                            result.success(true)
                        }
                    }
                    "requestNotificationPermission" -> {
                        // Android 13+ 运行时申请 POST_NOTIFICATIONS；低版本直接视为已授权
                        if (Build.VERSION.SDK_INT >= 33) {
                            val perm = "android.permission.POST_NOTIFICATIONS"
                            if (checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) {
                                result.success(true)
                            } else {
                                pendingNotifyResult = result
                                requestPermissions(arrayOf(perm), 9001)
                            }
                        } else {
                            result.success(true)
                        }
                    }
                    "openNotificationSettings" -> {
                        // 跳系统应用通知设置页（Android 8+ 通用入口）
                        val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        startActivity(i)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "pushhub/local_hub")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "startForeground" -> {
                        startLocalHubForeground()
                        result.success(true)
                    }
                    "stopForeground" -> {
                        stopService(Intent(this, LocalHubService::class.java))
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun showPushNotification(title: String, body: String): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            return false
        }
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        val channelId = "pushhub_push"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(NotificationChannel(channelId, "PushHub 推送", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "PushHub 新消息通知"
            })
        }
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val flags = if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val pi = PendingIntent.getActivity(this, 0, launch ?: Intent(), flags)
        val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channelId)
        } else {
            @Suppress("DEPRECATION") Notification.Builder(this).setPriority(Notification.PRIORITY_HIGH)
        }
        b.setSmallIcon(applicationInfo.icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(pi)
            .setAutoCancel(true)
        nm.notify((System.currentTimeMillis() / 1000).toInt(), b.build())
        return true
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 9001) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            pendingNotifyResult?.success(granted)
            pendingNotifyResult = null
        }
    }

    private fun startLocalHubForeground() {
        val intent = Intent(this, LocalHubService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }
}
