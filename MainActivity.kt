package PACKAGE_NAME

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
