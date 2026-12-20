using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace SparkZip
{
    /// <summary>Answer of the portal's GET /api/apps/sparkzip/latest?current=&lt;versionCode&gt;.</summary>
    public sealed class UpdateInfo
    {
        public bool Update;
        public Version Version;
        public int VersionCode;
        public string Url;      // absolute download URL of SparkZip-Setup-x.y.z.exe
        public string Sha256;   // lower-case hex
        public string Notes = "";
    }

    /// <summary>
    /// Update flow (portal contract, docs/apps.md): latest API → download the setup exe to a temp
    /// folder → check SHA-256 → run it with "/SILENT --wait &lt;pid&gt;" → exit. The setup waits for this
    /// process, replaces the installed files and starts the new version.
    /// </summary>
    public static class Updater
    {
        public const string AppId = "sparkzip";

        /// <summary>Fixed update server (the Spark portal behind this domain). Not shown or editable in the app.</summary>
        const string UpdateHost = "update.sonic.pe.kr";
        static readonly string[] UpdateBases = { "https://" + UpdateHost, "http://" + UpdateHost };

        public static Version Current { get { return Assembly.GetExecutingAssembly().GetName().Version; } }
        public static string CurrentText { get { return Current.ToString(3); } }
        public static int Code(Version v) { return v.Major * 10000 + v.Minor * 100 + Math.Max(0, v.Build); }
        public static int CurrentCode { get { return Code(Current); } }

        static Updater()
        {
            try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch { }
        }

        static string Str(string json, string name)
        {
            var m = Regex.Match(json, "\"" + name + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
            return m.Success ? Regex.Unescape(m.Groups[1].Value) : null;
        }

        static string Raw(string json, string name)
        {
            var m = Regex.Match(json, "\"" + name + "\"\\s*:\\s*([^,}\\s]+)");
            return m.Success ? m.Groups[1].Value : null;
        }

        public static string ApiUrl(string portalBase)
        {
            return portalBase.TrimEnd('/') + "/api/apps/" + AppId + "/latest?current=" + CurrentCode;
        }

        public static UpdateInfo Parse(string json, string apiUrl)
        {
            var info = new UpdateInfo { Update = Raw(json, "update") == "true" };
            string ver = Str(json, "versionName");
            if (!string.IsNullOrEmpty(ver)) info.Version = new Version(ver.TrimStart('v', 'V'));
            int code; if (int.TryParse(Raw(json, "versionCode"), out code)) info.VersionCode = code;
            // Prefer the path the server gives, resolved against the address we actually reached,
            // so the download goes through the same domain as the check.
            string url = Str(json, "url") ?? Str(json, "latestUrl");
            if (!string.IsNullOrEmpty(url)) info.Url = new Uri(new Uri(apiUrl), url).ToString();
            info.Sha256 = (Str(json, "sha256") ?? "").ToLowerInvariant();
            info.Notes = Str(json, "notes") ?? "";
            if (info.Version == null && info.VersionCode > 0)
                info.Version = new Version(info.VersionCode / 10000, info.VersionCode / 100 % 100, info.VersionCode % 100);
            if (info.Version == null) throw new InvalidDataException("업데이트 정보 형식이 올바르지 않습니다.");
            if (info.Update && string.IsNullOrEmpty(info.Url)) throw new InvalidDataException("업데이트 파일 주소가 없습니다.");
            return info;
        }

        static string Get(string url, int timeoutMs)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.UserAgent = "SparkZip/" + CurrentText;
            req.Headers[HttpRequestHeader.CacheControl] = "no-cache";
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                return r.ReadToEnd();
        }

        /// <summary>Asks the portal for the newest version. Throws on network / format errors.</summary>
        public static UpdateInfo Check(string portalBase, int timeoutMs = 8000)
        {
            string api = ApiUrl(portalBase);
            return Parse(Get(api, timeoutMs), api);
        }

        /// <summary>Checks the fixed update server (HTTPS first, then HTTP).</summary>
        public static UpdateInfo CheckDefault(int timeoutMs = 8000)
        {
            Exception last = null;
            foreach (var b in UpdateBases)
            {
                try { return Check(b, timeoutMs); }
                catch (Exception ex) { last = ex; }
            }
            throw last;
        }

        public static bool IsNewer(UpdateInfo info)
        {
            return info != null && info.Version != null && !string.IsNullOrEmpty(info.Url) && Code(info.Version) > CurrentCode;
        }

        public static string Sha256Of(string file)
        {
            using (var s = File.OpenRead(file))
            using (var h = SHA256.Create())
                return string.Concat(h.ComputeHash(s).Select(b => b.ToString("x2")));
        }

        /// <summary>Downloads and verifies the setup exe. Returns its path.</summary>
        public static string Download(UpdateInfo info, Action<int> progress, CancellationToken ct)
        {
            string work = Path.Combine(Path.GetTempPath(), "SparkZip-update-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(work);
            string file = Path.Combine(work, "SparkZip-Setup-" + info.Version.ToString(3) + ".exe");
            using (var wc = new WebClient())
            {
                wc.Headers[HttpRequestHeader.UserAgent] = "SparkZip/" + CurrentText;
                var done = new ManualResetEventSlim();
                Exception error = null;
                wc.DownloadProgressChanged += (s, e) => { if (progress != null) progress(e.ProgressPercentage); };
                wc.DownloadFileCompleted += (s, e) => { error = e.Error; done.Set(); };
                using (ct.Register(() => wc.CancelAsync()))
                {
                    wc.DownloadFileAsync(new Uri(info.Url), file);
                    done.Wait();
                }
                if (ct.IsCancellationRequested) throw new OperationCanceledException();
                if (error != null) throw error;
            }
            if (!string.IsNullOrEmpty(info.Sha256) && Sha256Of(file) != info.Sha256)
                throw new InvalidDataException("내려받은 파일이 손상되었습니다 (SHA-256 불일치).");
            var head = new byte[2];
            using (var s = File.OpenRead(file)) s.Read(head, 0, 2);
            if (head[0] != 'M' || head[1] != 'Z') throw new InvalidDataException("내려받은 파일이 실행 파일이 아닙니다.");
            return file;
        }

        /// <summary>Runs the downloaded setup silently. The caller must exit right after.</summary>
        public static Process Launch(string setupExe, bool restart = true)
        {
            string appDir = Path.GetDirectoryName(Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath));
            string args = "/SILENT --wait " + Process.GetCurrentProcess().Id + " --dir " + SevenZip.Quote(appDir) + (restart ? "" : " --no-restart");
            return Process.Start(new ProcessStartInfo(setupExe, args) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(setupExe) });
        }

        /// <summary>Deletes the temp folder a setup ran from, after it exits.</summary>
        public static void CleanupLater(string exePath)
        {
            string tempRoot = Path.GetTempPath().TrimEnd('\\');
            string dir = Path.GetDirectoryName(Path.GetFullPath(exePath));
            if (!Path.GetFileName(dir).StartsWith("SparkZip-update-", StringComparison.OrdinalIgnoreCase)
                || !dir.StartsWith(tempRoot, StringComparison.OrdinalIgnoreCase)) return;
            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rmdir /s /q \"" + dir + "\"")
                { CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = tempRoot });
            }
            catch { }
        }
    }
}
