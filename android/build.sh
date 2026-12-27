#!/usr/bin/env bash
# build.sh —— OpenFinLens 安卓壳构建脚本（无 Gradle / 无 Android Studio）
# 工具链（全部免安装，android/toolchain/ 内，勿提交）：
#   jdk17.zip            Temurin JDK 17（或任意 JDK 目录；也可用 OFL_JDK_BIN 指向 bin 目录）
#   aapt2.zip            aapt2（Windows 为 aapt2.exe；Linux 可用 OFL_AAPT2 指定）
#   android-33.jar       编译平台 jar（Sable/android-platforms；也可用 OFL_AJAR 覆盖）
#   r8.jar               D8 dexer（patched/官方 r8）
#   uber-apk-signer.jar  对齐+签名+校验（patrickfav/uber-apk-signer）
# 签名：
#   正式发布：CI 从 Secrets 恢复 android/toolchain/release.keystore 并传 OFL_KEYSTORE + 口令；
#   本地若存在 toolchain/release.keystore + toolchain/release.env 会自动复用同一发布密钥，
#   否则首次生成机器专属 toolchain/debug.keystore（仅本机测试，与 CI 发布密钥签名不同）。
# 用法：cd android && bash build.sh
set -e
cd "$(dirname "$0")"

TC=toolchain
OUT=build
AJAR="${OFL_AJAR:-$TC/android-33.jar}"   # 编译平台 jar（API 33；壳运行时只依赖远古 API，minSdk=21 / targetSdk=33）
if [ ! -f "$AJAR" ]; then
  echo "缺少编译平台 jar：$AJAR（放入 android/toolchain/android-33.jar 或设置 OFL_AJAR）" >&2
  exit 1
fi
rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/gen"

# 0.5) 自动版本解析（CI 每次 main push 都会自动递增 versionCode 并附加站点版本号）
#   VERSION_NAME = AndroidManifest 基准 versionName + "-" + 站点 ?v=（如 2.0.0-20261227a）
#   VERSION_CODE = max(AndroidManifest 基线 versionCode, git 提交数)
#   OFL_VERSION / OFL_VERSION_CODE 可显式覆盖（workflow_dispatch / 本地手动构建）
MANIFEST_SRC=AndroidManifest.xml
BASE_NAME=$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$MANIFEST_SRC" | head -1)
BASE_CODE=$(sed -n 's/.*android:versionCode="\([0-9][0-9]*\)".*/\1/p' "$MANIFEST_SRC" | head -1)
SITE_VERSION=$(sed -n 's/.*?v=\(20[0-9]\{6\}[a-z]\{1,2\}\).*/\1/p' ../apps/terminal/index.html 2>/dev/null | head -1)
VERSION="${OFL_VERSION:-}"
if [ -z "$VERSION" ]; then
  if [ -n "$SITE_VERSION" ]; then VERSION="${BASE_NAME}-${SITE_VERSION}"; else VERSION="$BASE_NAME"; fi
fi
VERSION=$(printf '%s' "$VERSION" | tr ' /' '--')
VERSION_CODE="${OFL_VERSION_CODE:-}"
if [ -z "$VERSION_CODE" ]; then
  GIT_COUNT=$(git rev-list --count HEAD 2>/dev/null || echo 0)
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]; then
    echo "[版本] 警告：当前仓库为浅克隆，git 提交数($GIT_COUNT)不完整，本地构建回退版本基线 $BASE_CODE；需与 CI 对齐时请设置 OFL_VERSION_CODE"
  fi
  if [ "$GIT_COUNT" -gt "$BASE_CODE" ] 2>/dev/null; then VERSION_CODE="$GIT_COUNT"; else VERSION_CODE="$BASE_CODE"; fi
fi
echo "[版本] versionName=$VERSION  versionCode=$VERSION_CODE  site=${SITE_VERSION:-n/a}"
sed -e "s/android:versionCode=\"[0-9][0-9]*\"/android:versionCode=\"${VERSION_CODE}\"/" \
    -e "s/android:versionName=\"[^\"]*\"/android:versionName=\"${VERSION}\"/" \
    "$MANIFEST_SRC" > "$OUT/AndroidManifest.xml"

# 0) 工具链解压。CI（Linux）与本地（Windows）双环境——aapt2 可执行文件名由 OFL_AAPT2 覆盖。
if [ ! -d "$TC/jdk" ]; then
  echo "[0/6] 解压 JDK…"
  mkdir -p "$TC/jdk"
  unzip -q "$TC/jdk17.zip" -d "$TC/jdk"
fi
JDK_BIN="${OFL_JDK_BIN:-$(ls -d "$TC"/jdk/jdk-*/bin 2>/dev/null | head -1)}"
if [ -z "$JDK_BIN" ] || { [ ! -f "$JDK_BIN/javac" ] && [ ! -f "$JDK_BIN/javac.exe" ]; }; then
  echo "缺少 JDK：请解压 toolchain/jdk17.zip 到 toolchain/jdk/jdk-*/ 或设置 OFL_JDK_BIN" >&2
  exit 1
fi
if [ ! -f "$TC/aapt2/aapt2.exe" ] && [ ! -f "$TC/aapt2/aapt2" ]; then
  mkdir -p "$TC/aapt2"
  unzip -q -o "$TC/aapt2.zip" -d "$TC/aapt2"
fi
if [ -n "${OFL_AAPT2:-}" ]; then
  AAPT2="$OFL_AAPT2"
elif [ -f "$TC/aapt2/aapt2.exe" ]; then
  AAPT2="$TC/aapt2/aapt2.exe"
else
  AAPT2="$TC/aapt2/aapt2"
fi
if [ ! -f "$AAPT2" ]; then
  echo "缺少 aapt2：$AAPT2（放入 toolchain/aapt2/ 或设置 OFL_AAPT2）" >&2
  exit 1
fi

# 1) 图标资源已入库（res/mipmap-*/ic_launcher.png）；旧 gen_icons.py 与官方斜切四柱 Logo 不一致，
#    已删除——缺失时由 aapt2 显式失败，而不是静默生成错误品牌图标。

# 2) 资源编译 + 链接（生成资源 APK 与 R.java）
echo "[1/6] aapt2 compile/link…"
"$AAPT2" compile --dir res -o "$OUT/res.zip"
"$AAPT2" link -o "$OUT/app.unaligned.apk" -I "$AJAR" \
  --manifest "$OUT/AndroidManifest.xml" -R "$OUT/res.zip" --java "$OUT/gen" --auto-add-overlay

# 3) javac（android.jar 为 bootclasspath）
echo "[2/6] javac…"
if ! "$JDK_BIN/javac" -J-Duser.language=en -encoding UTF-8 -source 8 -target 8 -nowarn \
  -classpath "$AJAR" \
  -d "$OUT/classes" src/com/openfinlens/app/*.java "$OUT/gen/com/openfinlens/app/R.java" > "$OUT/javac.log" 2>&1; then
  echo "javac failed:"; cat "$OUT/javac.log"; exit 1
fi

# 4) d8 → classes.dex
echo "[3/6] d8 dex…"
"$JDK_BIN/java" -cp "$TC/r8.jar" com.android.tools.r8.D8 --release \
  --min-api 21 \
  --output "$OUT/dex" $(find "$OUT/classes" -name "*.class")

# 5) classes.dex 并入 APK（python zipfile 追加）
echo "[4/6] 打包…"
# CI（Linux）只有 python3，本地（Windows）只有 python——取先到者
PY_BIN=$(command -v python3 || command -v python)
"$PY_BIN" - <<'PY'
import zipfile
src = "build/app.unaligned.apk"
dst = "build/app.apk"
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
    for it in zin.infolist():
        if it.filename == "classes.dex":
            continue
        zout.writestr(it, zin.read(it.filename))
with zipfile.ZipFile(dst, "a", zipfile.ZIP_DEFLATED) as z:
    z.write("build/dex/classes.dex", "classes.dex")
print("packed", dst)
PY

# 6) 对齐 + 签名 + 校验（uber-apk-signer 一步完成）
echo "[5/6] 签名…"
SIGN_KS="${OFL_KEYSTORE:-}"
if [ -z "$SIGN_KS" ] && [ -f "$TC/release.keystore" ] && [ -f "$TC/release.env" ]; then
  # 本地复用 CI 同一发布密钥（release.env 与 keystore 均在 gitignore 的 toolchain/ 下）
  # shellcheck disable=SC1090
  . "$TC/release.env"
  SIGN_KS="$TC/release.keystore"
fi
if [ -n "$SIGN_KS" ]; then
  if [ ! -f "$SIGN_KS" ]; then
    echo "指定的签名密钥不存在：$SIGN_KS" >&2
    exit 1
  fi
  echo "  使用外部签名密钥：$SIGN_KS"
  "$JDK_BIN/java" -jar "$TC/uber-apk-signer.jar" --apks "$OUT/app.apk" \
    --ks "$SIGN_KS" --ksAlias "${OFL_KEY_ALIAS:-openfinlens}" \
    --ksPass "${OFL_KEYSTORE_PASS:-${OFL_KEY_PASS:-openfinlens}}" \
    --ksKeyPass "${OFL_KEY_PASS:-${OFL_KEYSTORE_PASS:-openfinlens}}" \
    --overwrite
else
  # 本地开发默认：首次自动生成机器专属 debug 密钥并复用（仅本机测试；与 CI 发布密钥签名不同，不可互覆盖）
  if [ ! -f "$TC/debug.keystore" ]; then
    "$JDK_BIN/keytool" -genkeypair -keystore "$TC/debug.keystore" -alias openfinlens \
      -keyalg RSA -keysize 2048 -validity 10000 -storepass openfinlens \
      -dname "CN=OpenFinLens, OU=OpenFinLens, O=OpenFinLens, C=CN" > /dev/null 2>&1
  fi
  echo "  使用本机 debug 密钥（仅本地测试；正式发布由 CI 使用独立发布密钥）"
  "$JDK_BIN/java" -jar "$TC/uber-apk-signer.jar" --apks "$OUT/app.apk" \
    --ks "$TC/debug.keystore" --ksAlias openfinlens --ksPass openfinlens --ksKeyPass openfinlens \
    --overwrite
fi

echo "[6/6] 完成：$OUT/app.apk（已对齐+签名）"
# 出库文件名：稳定最新名 OpenFinLens.apk（滚动 Release / 站内下载链接）+ 版本名 OpenFinLens-v<版本>.apk
printf 'VERSION_NAME=%s\nVERSION_CODE=%s\nSITE_VERSION=%s\n' "$VERSION" "$VERSION_CODE" "${SITE_VERSION:-}" > "$OUT/version.env"
cp "$OUT/app.apk" "OpenFinLens.apk"
cp "$OUT/app.apk" "OpenFinLens-v${VERSION}.apk"
ls -la "$OUT/app.apk" "OpenFinLens.apk" "OpenFinLens-v${VERSION}.apk"
