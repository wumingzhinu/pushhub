#!/usr/bin/env bash
# CI 用：flutter create 生成脚手架后，应用图标资源与原生前台服务补丁。
# 前置：已在 app/ 下执行 flutter create --platforms=android --project-name pushhub_app
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
APP=app
RES=$APP/android/app/src/main/res

# 1) 图标资源（legacy + adaptive 前景/单色 + 背景色）
for d in mipmap-mdpi mipmap-hdpi mipmap-xhdpi mipmap-xxhdpi mipmap-xxxhdpi; do
  mkdir -p "$RES/$d"
  cp packaging/icons/android/$d/*.png "$RES/$d/"
done
mkdir -p "$RES/mipmap-anydpi-v26" "$RES/values"
cp packaging/android-overlay/res/mipmap-anydpi-v26/*.xml "$RES/mipmap-anydpi-v26/"
cp packaging/android-overlay/res/values/ic_launcher_background.xml "$RES/values/"

# 2) Kotlin 覆盖（MainActivity 注册 MethodChannel + 前台服务）
NS="$(grep -oE 'namespace[[:space:]]*=[[:space:]]*"[^"]+"' "$APP/android/app/build.gradle.kts" 2>/dev/null | head -1 | sed 's/.*"\(.*\)"/\1/')"
[ -z "${NS:-}" ] && NS=com.example.pushhub_app
KT=$APP/android/app/src/main/kotlin/$(echo "$NS" | tr '.' '/')
mkdir -p "$KT"
sed "s/PACKAGE_NAME/$NS/g" packaging/android-overlay/MainActivity.kt > "$KT/MainActivity.kt"
sed "s/PACKAGE_NAME/$NS/g" packaging/android-overlay/LocalHubService.kt > "$KT/LocalHubService.kt"

# 3) Manifest：前台服务权限 + service 声明 + 本机 http 明文
M=$APP/android/app/src/main/AndroidManifest.xml
# 联网权限（flutter create 主清单不含 INTERNET：缺失时 getaddrinfo 报 errno=7、bind 报 EPERM errno=1）
if ! grep -q 'android.permission.INTERNET' "$M"; then
  sed -i 's#<application#<uses-permission android:name="android.permission.INTERNET" />\n    <application#' "$M"
fi
if ! grep -q 'android.permission.FOREGROUND_SERVICE"' "$M"; then
  sed -i 's#<application#<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n    <application#' "$M"
fi
if ! grep -q 'usesCleartextTraffic' "$M"; then
  # 模板里 <application 后直接换行（无空格属性），按无空格锚点插入
  sed -i '0,/<application/s#<application#<application\n        android:usesCleartextTraffic="true"#' "$M"
fi
if ! grep -q 'LocalHubService' "$M"; then
  sed -i 's#</application>#        <service android:name=".LocalHubService" android:exported="false" android:foregroundServiceType="dataSync" />\n    </application>#' "$M"
fi
# 4) 固定 release 签名：android/key.properties 存在时用其 signingConfig（CI 解码 Secrets 生成），否则回退 debug
GB=$APP/android/app/build.gradle.kts
if [ -f "$GB" ] && ! grep -q 'pushhubReleaseSigning' "$GB"; then
  python3 - "$GB" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
needle = 'signingConfig = signingConfigs.getByName("debug")'
if s.count(needle) != 1:
    print('WARN: template release signingConfig line not found, skip signing patch')
    sys.exit(0)
replacement = """// pushhubReleaseSigning: key.properties（CI 由 Secrets 解码生成）存在时用固定 release 签名
        val pushhubReleaseProps = Properties()
        val pushhubReleasePropsFile = rootProject.file("key.properties")
        if (pushhubReleasePropsFile.exists()) {
            pushhubReleasePropsFile.inputStream().use { stream -> pushhubReleaseProps.load(stream) }
        }
        signingConfig = if (pushhubReleasePropsFile.exists())
            signingConfigs.create("pushhubRelease") {
                storeFile = file(pushhubReleaseProps.getProperty("storeFile"))
                storePassword = pushhubReleaseProps.getProperty("storePassword")
                keyAlias = pushhubReleaseProps.getProperty("keyAlias")
                keyPassword = pushhubReleaseProps.getProperty("keyPassword")
            }
        else
            signingConfigs.getByName("debug")"""
s = s.replace(needle, replacement)
if 'import java.util.Properties' not in s:
    s = 'import java.util.Properties\n' + s
open(p, 'w', encoding='utf-8').write(s)
print('build.gradle.kts: fixed-release signing patched')
PYEOF
fi

echo "android overlay applied (ns=$NS)"
