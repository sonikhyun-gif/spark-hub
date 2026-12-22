using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace SparkZip
{
    /// <summary>
    /// Per-operation log. Every compress / extract / update writes a log while it runs:
    /// success (or user cancel / wrong password) deletes it at once; a failure turns it into an
    /// error report in reports\pending, which <see cref="Reporter"/> sends to the server on a later start.
    /// Folder: %LOCALAPPDATA%\SparkZip\logs
    /// </summary>
    public sealed class OpLog
    {
        public static string Root
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SparkZip", "logs"); }
        }
        static string RunningDir { get { return Path.Combine(Root, "running"); } }
        public static string PendingDir { get { return Path.Combine(Root, "pending"); } }

        /// <summary>Log of the operation running on this thread (7z calls write into it).</summary>
        [ThreadStatic] public static OpLog Current;

        public readonly string Id = Guid.NewGuid().ToString();
        public readonly string Operation;
        readonly string _path;
        readonly object _lock = new object();
        bool _closed;

        OpLog(string operation, string path) { Operation = operation; _path = path; }

        public static OpLog Start(string operation, string subject)
        {
            OpLog log;
            try
            {
                Directory.CreateDirectory(RunningDir);
                string name = DateTime.Now.ToString("yyyyMMdd-HHmmss") + "_" + Process.GetCurrentProcess().Id + "_" + Safe(operation) + "_" + Guid.NewGuid().ToString("N").Substring(0, 6) + ".log";
                log = new OpLog(operation, Path.Combine(RunningDir, name));
            }
            catch { log = new OpLog(operation, null); }
            log.Write("SparkZip " + Updater.CurrentText + " | " + Environment.OSVersion + " | " + operation + " | " + subject);
            return log;
        }

        static string Safe(string s) { return Regex.Replace(s ?? "op", @"[^\w\-]", "_"); }

        /// <summary>Hides passwords ("-pSECRET") before anything is written.</summary>
        public static string Mask(string s)
        {
            return s == null ? null : Regex.Replace(s, @"(^|\s|"")-p(?!\s|"")[^\s""]*", "$1-p***");
        }

        public void Write(string line)
        {
            if (_path == null || _closed) return;
            lock (_lock)
            {
                try { File.AppendAllText(_path, DateTime.Now.ToString("HH:mm:ss.fff") + "  " + Mask(line) + Environment.NewLine, Encoding.UTF8); }
                catch { }
            }
        }

        public static void W(string line) { var c = Current; if (c != null) c.Write(line); }

        /// <summary>Finished fine: the log is not kept.</summary>
        public void Success()
        {
            _closed = true;
            if (_path != null) try { File.Delete(_path); } catch { }
        }

        /// <summary>Failed: keep it as an error report for the server.</summary>
        public void Fail(string summary, string detail, string kind = "operation")
        {
            if (_closed) return;
            Write("FAILED: " + summary);
            _closed = true;
            string text = "";
            if (_path != null) { try { text = File.ReadAllText(_path, Encoding.UTF8); File.Delete(_path); } catch { } }
            Reporter.Save(Id, kind, Operation, summary, detail, text);
        }

        /// <summary>
        /// Logs left in "running" by a process that is gone mean SparkZip stopped mid-operation
        /// (crash, killed, power loss): report them.
        /// </summary>
        public static int CollectAbandoned()
        {
            int n = 0;
            try
            {
                if (!Directory.Exists(RunningDir)) return 0;
                foreach (var f in Directory.GetFiles(RunningDir, "*.log"))
                {
                    var parts = Path.GetFileNameWithoutExtension(f).Split('_');
                    int pid;
                    if (parts.Length < 3 || !int.TryParse(parts[1], out pid) || Alive(pid)) continue;
                    string text = "";
                    try { text = File.ReadAllText(f, Encoding.UTF8); } catch { continue; }
                    Reporter.Save(Guid.NewGuid().ToString(), "crash", parts[2], "작업 도중 SparkZip이 종료되었습니다 (강제 종료 또는 충돌)", "", text);
                    try { File.Delete(f); } catch { }
                    n++;
                }
            }
            catch { }
            return n;
        }

        static bool Alive(int pid)
        {
            try { var p = Process.GetProcessById(pid); return !p.HasExited && p.ProcessName.IndexOf("SparkZip", StringComparison.OrdinalIgnoreCase) >= 0; }
            catch { return false; }
        }
    }

    /// <summary>Saves error reports locally and sends them to the error server.</summary>
    public static class Reporter
    {
        const int MaxPending = 100;
        const int MaxLogChars = 200000;

        public static string Json(string s)
        {
            if (s == null) return "null";
            var sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }

        public static string Save(string id, string kind, string operation, string summary, string detail, string log)
        {
            try
            {
                Directory.CreateDirectory(OpLog.PendingDir);
                if (log != null && log.Length > MaxLogChars) log = log.Substring(log.Length - MaxLogChars);
                string json = "{"
                    + "\"id\":" + Json(id)
                    + ",\"app\":\"sparkzip\""
                    + ",\"version\":" + Json(Updater.CurrentText)
                    + ",\"os\":" + Json(Environment.OSVersion.ToString() + (Environment.Is64BitOperatingSystem ? " x64" : ""))
                    + ",\"machine\":" + Json(Environment.MachineName)
                    + ",\"time\":" + Json(DateTimeOffset.Now.ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture))
                    + ",\"kind\":" + Json(kind)
                    + ",\"operation\":" + Json(operation)
                    + ",\"summary\":" + Json(OpLog.Mask(Trim(summary, 300)))
                    + ",\"detail\":" + Json(OpLog.Mask(Trim(detail, 50000)))
                    + ",\"log\":" + Json(OpLog.Mask(log ?? ""))
                    + "}";
                string path = Path.Combine(OpLog.PendingDir, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "_" + id + ".json");
                File.WriteAllText(path, json, new UTF8Encoding(false));
                // Never let reports pile up without limit.
                var all = Directory.GetFiles(OpLog.PendingDir, "*.json").OrderBy(f => f).ToList();
                for (int i = 0; i < all.Count - MaxPending; i++) try { File.Delete(all[i]); } catch { }
                return path;
            }
            catch { return null; }
        }

        static string Trim(string s, int max)
        {
            s = (s ?? "").Trim();
            return s.Length > max ? s.Substring(0, max) + " …" : s;
        }

        /// <summary>An unexpected exception anywhere in the app.</summary>
        public static void Crash(Exception ex, string where)
        {
            var log = OpLog.Current;
            if (log != null) { log.Fail(ex.GetType().Name + ": " + ex.Message, ex.ToString(), "crash"); return; }
            Save(Guid.NewGuid().ToString(), "crash", where, ex.GetType().Name + ": " + ex.Message, ex.ToString(), "");
        }

        public static int PendingCount
        {
            get { try { return Directory.Exists(OpLog.PendingDir) ? Directory.GetFiles(OpLog.PendingDir, "*.json").Length : 0; } catch { return 0; } }
        }

        /// <summary>Common error intake for all of the user's apps. Fixed; not shown or editable in the app.</summary>
        public const string FixServer = "https://fix.sonic.pe.kr";
        public const string AppId = "sparkzip";

        /// <summary>
        /// This app's signing key, injected at build time (dotnet build -p:FixKey=...) from a file on the
        /// build machine. Never stored in the repository. Empty in builds without it: reports are kept, not sent.
        /// </summary>
        public static string BuildKey
        {
            get
            {
                foreach (var a in typeof(Reporter).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyMetadataAttribute), false))
                {
                    var m = (System.Reflection.AssemblyMetadataAttribute)a;
                    if (m.Key == "FixKey") return m.Value ?? "";
                }
                return "";
            }
        }

        static string Hex(byte[] b) { return string.Concat(b.Select(x => x.ToString("x2"))); }

        /// <summary>
        /// Signature (contract v2): hex(HMAC-SHA256(key, app \n time \n nonce \n hex(SHA256(body)))),
        /// key = base64-decoded app key.
        /// </summary>
        public static string Sign(string keyBase64, string app, string time, string nonce, byte[] body)
        {
            string bodyHash;
            using (var sha = System.Security.Cryptography.SHA256.Create()) bodyHash = Hex(sha.ComputeHash(body));
            using (var h = new System.Security.Cryptography.HMACSHA256(Convert.FromBase64String(keyBase64)))
                return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(app + "\n" + time + "\n" + nonce + "\n" + bodyHash)));
        }

        /// <summary>Sends every pending report, signed; each one accepted is deleted. Returns how many were sent.</summary>
        public static int SendPending(string serverBase, string keyBase64, int timeoutMs = 6000)
        {
            int sent = 0;
            if (string.IsNullOrWhiteSpace(serverBase) || string.IsNullOrEmpty(keyBase64) || !Directory.Exists(OpLog.PendingDir)) return 0;
            string url = serverBase.TrimEnd('/') + "/api/reports";
            foreach (var f in Directory.GetFiles(OpLog.PendingDir, "*.json").OrderBy(x => x))
            {
                try
                {
                    byte[] body = File.ReadAllBytes(f);
                    var req = (HttpWebRequest)WebRequest.Create(url);
                    req.Method = "POST";
                    req.ContentType = "application/json; charset=utf-8";
                    req.Timeout = timeoutMs;
                    req.ReadWriteTimeout = timeoutMs;
                    req.UserAgent = "SparkZip/" + Updater.CurrentText;
                    req.ContentLength = body.Length;
                    string time = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
                    var nb = new byte[16];
                    using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) rng.GetBytes(nb);
                    string nonce = Hex(nb);
                    req.Headers["X-Fix-App"] = AppId;
                    req.Headers["X-Fix-Time"] = time;
                    req.Headers["X-Fix-Nonce"] = nonce;
                    req.Headers["X-Fix-Signature"] = Sign(keyBase64, AppId, time, nonce, body);
                    using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        int code = (int)resp.StatusCode;
                        if (code >= 200 && code < 300) { File.Delete(f); sent++; }
                    }
                }
                catch (WebException ex)
                {
                    var resp = ex.Response as HttpWebResponse;
                    // 400 (bad report) / 413 (too big): the server will never take this one; drop it.
                    // 401/403 (clock, key change), 429 and 5xx: keep it and try again next start.
                    if (resp != null && ((int)resp.StatusCode == 400 || (int)resp.StatusCode == 413))
                    { try { File.Delete(f); } catch { } continue; }
                    break;
                }
                catch { }
            }
            return sent;
        }

        /// <summary>Background send at start-up (any mode). Never shows anything.</summary>
        public static void SendPendingInBackground()
        {
            if (!Settings.SendErrorReports) return;
            new Thread(() =>
            {
                try
                {
                    OpLog.CollectAbandoned();
                    if (PendingCount > 0) SendPending(FixServer, BuildKey);
                }
                catch { }
            }) { IsBackground = true, Priority = ThreadPriority.BelowNormal }.Start();
        }
    }
}
