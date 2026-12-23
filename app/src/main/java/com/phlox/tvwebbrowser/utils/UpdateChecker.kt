package com.phlox.tvwebbrowser.utils

import com.phlox.tvwebbrowser.net.AppProxy
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import android.text.Html
import android.view.LayoutInflater
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.VisibleForTesting
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import com.phlox.tvwebbrowser.R
import com.phlox.tvwebbrowser.databinding.DialogUpdateDownloadBinding
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * @param variant the variant of the app (`BuildConfig.FLAVOR_webengine`): the WebView and the GeckoView variants are
 * different apps, so each one updates only from its own APKs
 */
class UpdateChecker(val currentVersionCode: Int, val variant: String) {
    var versionCheckResult: UpdateCheckResult? = null

    class ChangelogEntry(val versionCode: Int, val versionName: String, val changes: String)
    class UpdateCheckResult(val latestVersionCode: Int, val latestVersionName: String, val channel:String,
                            val url: String, val changelog: ArrayList<ChangelogEntry>, val availableChannels: Array<String>)
    interface DialogCallback {
        fun download()
        fun later()
        fun settings()
    }

    fun check(urlOfVersionFile: String, channelsToCheck: Array<String>) {
        val urlConnection = AppProxy.open(URL(urlOfVersionFile)) as HttpURLConnection
        try {
            val content = urlConnection.inputStream.bufferedReader().use { it.readText() }
            versionCheckResult = parseVersionFile(content, channelsToCheck, Build.SUPPORTED_ABIS[0], Build.VERSION.SDK_INT)
        } finally {
            urlConnection.disconnect()
        }
    }

    /** Checks the latest release of the Gitee repository, the source of the app's updates */
    fun checkGiteeLatestRelease(apiUrl: String) {
        val connection = AppProxy.open(URL(apiUrl)) as HttpURLConnection
        try {
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("User-Agent", "songzi-browser")
            if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                throw IOException("HTTP ${connection.responseCode}")
            }
            val content = connection.inputStream.bufferedReader().use { it.readText() }
            versionCheckResult = parseGiteeRelease(content)
        } finally {
            connection.disconnect()
        }
    }

    /** Reads the answer of `releases/latest` of the Gitee API */
    @VisibleForTesting
    fun parseGiteeRelease(content: String): UpdateCheckResult {
        val json = JSONObject(content)
        val tagName = json.optString("tag_name")
        val versionName = VERSION_IN_TEXT.find(tagName)?.groupValues?.get(1)
            ?: VERSION_IN_TEXT.find(json.optString("name"))?.groupValues?.get(1) ?: ""
        val versionCode = versionNameToVersionCode(versionName)
        var url = ""
        val assets = json.optJSONArray("assets")
        if (assets != null) {
            for (i in 0 until assets.length()) {
                val asset = assets.getJSONObject(i)
                val name = asset.optString("name")
                if (!name.endsWith(".apk", ignoreCase = true)) continue
                val assetUrl = asset.optString("browser_download_url")
                if (assetUrl.isEmpty()) continue
                //the APK of the app, not an APK of another asset
                if (url.isEmpty() || name.startsWith("songzi-browser")) url = assetUrl
            }
        }
        val displayName = if (versionName.isEmpty()) tagName else "v$versionName"
        val changelog = arrayListOf(ChangelogEntry(versionCode, displayName, markdownToHtml(json.optString("body"))))
        return UpdateCheckResult(if (url.isEmpty()) 0 else versionCode, displayName, "Gitee", url, changelog, emptyArray())
    }

    /** Turns the Markdown of a release into the simple HTML the update dialog shows */
    private fun markdownToHtml(markdown: String): String {
        val html = StringBuilder()
        val lines = markdown.lines().map { it.trim() }.dropLastWhile { it.isEmpty() }
        for (line in lines) {
            if (line.isEmpty()) {
                html.append("<br>")
                continue
            }
            var text = line.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            val heading = text.startsWith("#")
            if (heading) text = text.trimStart('#').trimStart()
            text = text.replace(BOLD_REGEX, "<b>$1</b>").replace("`", "")
            if (text.startsWith("- ") || text.startsWith("* ")) text = "• " + text.substring(2)
            if (heading) text = "<b>$text</b>"
            html.append(text).append("<br>")
        }
        return html.toString().removeSuffix("<br>")
    }

    /**
     * A channel gives its APK in `url`, the APKs for each ABI in `urls` and the lowest Android version in `minAPI`.
     * These fields are for [CHANNEL_APKS_VARIANT], also read by the versions that know no variants; the other variants
     * take them from the object of their name in `variants` of the channel and get no update from a channel without it.
     */
    @VisibleForTesting
    fun parseVersionFile(content: String, channelsToCheck: Array<String>, currentCPUArch: String, sdkInt: Int): UpdateCheckResult {
        val json = JSONObject(content)
        val channelsJson = json.getJSONArray("channels")
        var latestVersionCode = 0
        var latestVersionName = ""
        var url = ""
        var latestVersionChannelName = ""
        val availableChannels = ArrayList<String>()
        for (i in 0 until channelsJson.length()) {
            val channelJson = channelsJson.getJSONObject(i)
            availableChannels.add(channelJson.getString("name"))
            if (!channelsToCheck.contains(channelJson.getString("name"))) continue
            val apksJson = channelJson.optJSONObject("variants")?.optJSONObject(variant)
                ?: if (variant == CHANNEL_APKS_VARIANT) channelJson else continue
            val minAPI = apksJson.optInt("minAPI", channelJson.optInt("minAPI", 21))
            if (latestVersionCode < channelJson.getInt("latestVersionCode") && minAPI <= sdkInt) {
                latestVersionCode = channelJson.getInt("latestVersionCode")
                latestVersionName = channelJson.getString("latestVersionName")
                url = apksJson.getString("url")
                if (apksJson.has("urls")) {
                    val urls = apksJson.getJSONArray("urls")
                    for (j in 0 until urls.length()) {
                        val fileUrl = urls.getString(j)
                        if (fileUrl.endsWith("$currentCPUArch.apk")) {
                            url = fileUrl
                            break
                        }
                    }
                }
                latestVersionChannelName = channelJson.getString("name")
            }
        }
        val changelogJson = json.getJSONArray("changelog")
        val changelog = ArrayList<ChangelogEntry>()
        for (i in 0 until changelogJson.length()) {
            val versionChangesJson = changelogJson.getJSONObject(i)
            changelog.add(ChangelogEntry(versionChangesJson.getInt("versionCode"),
                    versionChangesJson.getString("versionName"),
                    versionChangesJson.getString("changes")))
        }
        return UpdateCheckResult(latestVersionCode, latestVersionName, latestVersionChannelName, url, changelog, availableChannels.toTypedArray())
    }

    fun showUpdateDialog(context: Activity, callback: DialogCallback) {
        val version = versionCheckResult ?: return
        if (version.latestVersionCode < currentVersionCode) {
            throw IllegalStateException("Version less than current")
        }
        var message = ""
        for (changelogEntry in version.changelog) {
            if (changelogEntry.versionCode > currentVersionCode) {
                message += "<b>${changelogEntry.versionName}</b><br>" +
                        changelogEntry.changes.replace("\n", "<br>") + "<br>"
            }
        }
        val textView = TextView(context)
        textView.text = Html.fromHtml(message)
        val padding = Utils.D2P(context, 25f).toInt()
        textView.setPadding(padding, padding, padding, padding)
        AlertDialog.Builder(context)
                .setTitle(R.string.new_version_dialog_title)
                .setView(textView)
                .setPositiveButton(R.string.download) { _, _ -> callback.download() }
                .setNegativeButton(R.string.later) { _, _ -> callback.later() }
                .setNeutralButton(R.string.settings) { _, _ -> callback.settings() }
                .show()
    }

    suspend fun downloadUpdate(context: Activity, modelScope: CoroutineScope) {
        val update = versionCheckResult ?: return
        val vb = DialogUpdateDownloadBinding.inflate(LayoutInflater.from(context))
        val progressBar = vb.progressBar
        val dialog = AlertDialog.Builder(context)
            .setView(vb.root)
            .setCancelable(true)
            .show()
        var downloaded = false
        var downloadedFile = Utils.createTempFile(context, UPDATE_APK_FILE_NAME)
        var nextDialogUpdateTime = System.currentTimeMillis()

        val job = modelScope.launch(Dispatchers.IO) io_launch@{
            var input: InputStream? = null
            var output: OutputStream? = null
            var connection: HttpURLConnection? = null
            try {
                val url = URL(update.url)
                connection = AppProxy.open(url) as HttpURLConnection
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                connection.connect()

                if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                    withContext(Dispatchers.Main) {
                        Toast.makeText(context, (connection.responseMessage ?: context.getString(R.string.error)) +
                                " (${connection.responseCode})", Toast.LENGTH_LONG).show()
                    }
                    return@io_launch
                }

                var fileLength = connection.contentLength.toLong()
                if (fileLength == -1L) {
                    withContext(Dispatchers.Main) {
                        progressBar.isIndeterminate = true
                    }
                }

                input = connection.inputStream
                output = downloadedFile.outputStream()
                val data = ByteArray(8 * 1024)
                var total: Long = 0
                var count: Int
                do {
                    if (!isActive) {
                        return@io_launch
                    }
                    count = input!!.read(data)
                    if (count > 0) {
                        total += count.toLong()
                        output.write(data, 0, count)
                    }
                    if (fileLength != -1L && System.currentTimeMillis() >= nextDialogUpdateTime) {
                        withContext(Dispatchers.Main) {
                            progressBar.progress = (total * progressBar.max / fileLength).toInt()
                        }
                        nextDialogUpdateTime += 50
                    }
                } while (count != -1)
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    Toast.makeText(context, e.toString(), Toast.LENGTH_LONG).show()
                }
                return@io_launch
            } finally {
                output?.close()
                input?.close()
                connection?.disconnect()
            }

            downloaded = true
        }
        dialog.setOnCancelListener {
            job.cancel()
        }
        job.join()
        dialog.dismiss()

        if (!downloaded) return

        val apkURI = FileProvider.getUriForFile(
                context,
                context.applicationContext.packageName + ".provider", downloadedFile)

        val install = Intent(Intent.ACTION_VIEW)
        install.setDataAndType(apkURI, APK_MIME_TYPE)
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(install)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(context, R.string.error, Toast.LENGTH_SHORT).show()
        }
    }

    fun hasUpdate(): Boolean {
        val versionCheckResult = this.versionCheckResult ?: return false
        return versionCheckResult.latestVersionCode > currentVersionCode
    }

    companion object {
        /** The variant that has the app id of the versions knowing no variants: the APKs of a channel are its ones */
        const val CHANNEL_APKS_VARIANT = "geckoExcluded"
        private const val UPDATE_APK_FILE_NAME = "update.apk"
        private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
        private val VERSION_IN_TEXT = Regex("""v?(\d+(?:\.\d+)+)""")
        private val BOLD_REGEX = Regex("""\*\*(.+?)\*\*""")

        /**
         * Compares version names of the releases (3.0.5.4) by number: the code of the version file and
         * the version code of the app were not raised with each release
         */
        fun versionNameToVersionCode(versionName: String): Int {
            val match = VERSION_IN_TEXT.find(versionName) ?: return 0
            val parts = match.groupValues[1].split('.').map { it.toIntOrNull() ?: 0 }
            var code = 0
            for (i in 0 until 4) {
                code = code * 100 + parts.getOrElse(i) { 0 }.coerceIn(0, 99)
            }
            return code
        }
        fun clearTempFilesIfAny(context: Context) {
            var tempFile = File(context.cacheDir, UPDATE_APK_FILE_NAME)
            if (tempFile.exists()) {
                tempFile.delete()
            }
            tempFile = File(context.externalCacheDir, UPDATE_APK_FILE_NAME)
            if (tempFile.exists()) {
                tempFile.delete()
            }
        }
    }
}