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
        int _written;

        // Limits. "running" only holds logs of operations going on right now, so these are for the odd ones:
        // a huge engine message, or logs of processes that were killed.
        const int MaxLogChars = 200000;
        const int MaxRunning = 50;
        const int MaxRunningDays = 3;

        /// <summary>Second field of the first line. Logs without it come from older versions and may hold file names.</summary>
        const string Format = "SparkZip/2 ";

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
            // The subject's name stays out of the log; its type is enough.
            log.Write(Format + Updater.CurrentText + " | " + Environment.OSVersion + " | " + operation + " | <이름>" + Privacy.Ext(subject));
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
            if (_path == null || _closed || line == null) return;
            lock (_lock)
            {
                if (_written > MaxLogChars) return;
                if (_written + line.Length > MaxLogChars) line = line.Substring(0, MaxLogChars - _written) + " …(뒤는 줄였습니다)";
                _written += line.Length + 1;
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
            Recent.LastFailure = Operation + ": " + summary;
            Write("FAILED: " + summary);
            _closed = true;
            string text = "";
            if (_path != null) { try { text = File.ReadAllText(_path, Encoding.UTF8); File.Delete(_path); } catch { } }
            Reporter.Save(Id, kind, Operation, summary, detail, text);
        }

        /// <summary>
        /// Logs left in "running" by a process that is gone mean SparkZip stopped mid-operation
        /// (crash, killed, power loss): report them (or just delete them when reports are turned off).
        /// </summary>
        public static int CollectAbandoned()
        {
            int n = 0;
            try
            {
                if (!Directory.Exists(RunningDir)) return 0;
                // A reused process id can make a dead log look alive: old ones and any above the limit go first.
                var newest = new DirectoryInfo(RunningDir).GetFiles("*.log").OrderByDescending(x => x.LastWriteTimeUtc).ToList();
                for (int i = 0; i < newest.Count; i++)
                    if (i >= MaxRunning || newest[i].LastWriteTimeUtc < DateTime.UtcNow.AddDays(-MaxRunningDays)) try { newest[i].Delete(); } catch { }
                foreach (var f in Directory.GetFiles(RunningDir, "*.log"))
                {
                    var parts = Path.GetFileNameWithoutExtension(f).Split('_');
                    int pid;
                    if (parts.Length < 3 || !int.TryParse(parts[1], out pid) || Alive(pid)) continue;
                    string text = "";
                    try { text = File.ReadAllText(f, Encoding.UTF8); } catch { continue; }
                    if (text.Split('\n')[0].IndexOf("  " + Format, StringComparison.Ordinal) < 0) text = ""; // written by an older version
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
        // Reports that could not be sent yet. Oldest go first; what the user wrote is counted apart so that
        // a burst of automatic reports never pushes it out.
        public const int MaxAuto = 20;
        public const int MaxUser = 10;
        public const int MaxDays = 30;
        const int MaxLogChars = 60000;
        const int MaxDetailChars = 20000;
        public const string UserReport = "user-report";
        const string AutoSuffix = "_auto.json", UserSuffix = "_user.json";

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

        /// <summary>
        /// Stores a report for sending. Automatic ones are skipped when the user turned them off.
        /// Every text goes through <see cref="Privacy.Clean(string)"/> here, so nothing on disk or on the wire holds names or paths.
        /// </summary>
        public static string Save(string id, string kind, string operation, string summary, string detail, string log)
        {
            bool byUser = operation == UserReport;
            if (!byUser && !Settings.SendErrorReports) return null;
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
                    + ",\"summary\":" + Json(Trim(Privacy.Clean(summary), 300))
                    + ",\"detail\":" + Json(Trim(Privacy.Clean(detail), MaxDetailChars))
                    + ",\"log\":" + Json(Privacy.Clean(log))
                    + "}";
                string path = Path.Combine(OpLog.PendingDir, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "_" + id + (byUser ? UserSuffix : AutoSuffix));
                File.WriteAllText(path, json, new UTF8Encoding(false));
                Tidy();
                return path;
            }
            catch { return null; }
        }

        static bool IsUser(string file) { return file.EndsWith(UserSuffix, StringComparison.OrdinalIgnoreCase); }
        static bool IsAuto(string file) { return file.EndsWith(AutoSuffix, StringComparison.OrdinalIgnoreCase); }

        /// <summary>Applies the limits to the stored reports: number, age, and what the settings allow.</summary>
        public static void Tidy()
        {
            try
            {
                if (!Directory.Exists(OpLog.PendingDir)) return;
                var all = Directory.GetFiles(OpLog.PendingDir, "*.json").OrderByDescending(Path.GetFileName, StringComparer.Ordinal).ToList();
                bool auto = Settings.SendErrorReports;
                int users = 0, autos = 0;
                foreach (var f in all)
                {
                    // Neither suffix: stored by 1.3.0 or older, which still wrote file names into reports.
                    bool keep = IsUser(f) ? ++users <= MaxUser : IsAuto(f) && auto && ++autos <= MaxAuto;
                    if (keep && File.GetLastWriteTimeUtc(f) > DateTime.UtcNow.AddDays(-MaxDays)) continue;
                    try { File.Delete(f); } catch { }
                }
            }
            catch { }
        }

        static string Trim(string s, int max)
        {
            s = (s ?? "").Trim();
            return s.Length > max ? s.Substring(0, max) + " …" : s;
        }

        /// <summary>An unexpected exception anywhere in the app.</summary>
        public static void Crash(Exception ex, string where)
        {
            Recent.LastFailure = where + ": " + ex.GetType().Name;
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
        /// Sends every pending report, signed with this PC's certificate (enrolling first if needed);
        /// each one accepted is deleted. Returns how many were sent. Nothing is sent without a client.
        /// <paramref name="only"/>: send just this file. <paramref name="refused"/>: files the server will never take (deleted).
        /// </summary>
        public static int SendPending(string serverBase, FixClient client, string enrollUrl, int timeoutMs = 6000, string only = null, ICollection<string> refused = null)
        {
            int sent = 0;
            if (string.IsNullOrWhiteSpace(serverBase) || client == null || !Directory.Exists(OpLog.PendingDir)) return 0;
            var files = Directory.GetFiles(OpLog.PendingDir, "*.json").Where(x => only == null || x == only).OrderBy(x => x).ToList();
            if (files.Count == 0) return 0;
            var key = client.OpenKey();
            string err;
            var cert = client.EnsureCert(key, enrollUrl, timeoutMs, out err);
            if (cert == null && err != null && err.StartsWith("enroll HTTP 409"))
            {
                // This device id is already enrolled with another key (copied profile, lost key):
                // start over with a new device id and a new key, once.
                key.Dispose();
                client.Reset();
                key = client.OpenKey();
                cert = client.EnsureCert(key, enrollUrl, timeoutMs, out err);
            }
            using (key)
            {
                if (cert == null) return 0;
                string url = serverBase.TrimEnd('/') + "/api/reports";
                foreach (var f in files)
                {
                    try
                    {
                        byte[] body = File.ReadAllBytes(f);
                        var req = (HttpWebRequest)WebRequest.Create(url);
                        req.Method = "POST";
                        req.ContentType = "application/json; charset=utf-8";
                        req.AllowAutoRedirect = false; // a login page behind a redirect is not the intake
                        req.Timeout = timeoutMs;
                        req.ReadWriteTimeout = timeoutMs;
                        req.UserAgent = "SparkZip/" + Updater.CurrentText;
                        req.ContentLength = body.Length;
                        client.SignRequest(req, key, cert, body);
                        using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                        using (var resp = (HttpWebResponse)req.GetResponse())
                        {
                            int code = (int)resp.StatusCode;
                            if (code == 200 || code == 201) { File.Delete(f); sent++; }
                        }
                    }
                    catch (WebException ex)
                    {
                        var resp = ex.Response as HttpWebResponse;
                        // 400 (bad report) / 413 (too big): the server will never take this one; drop it.
                        // 401/403 (clock, revoked), 429 and 5xx: keep it and try again next start.
                        if (resp != null && ((int)resp.StatusCode == 400 || (int)resp.StatusCode == 413))
                        { try { File.Delete(f); } catch { } if (refused != null) refused.Add(f); continue; }
                        break;
                    }
                    catch { }
                }
            }
            return sent;
        }

        static bool WithSendLock(int waitMs, Action a)
        {
            Mutex m;
            try { m = new Mutex(false, @"Local\SparkZip.Fix.Send"); }
            catch { return false; } // e.g. held by a SparkZip running as administrator
            using (m)
            {
                bool mine;
                try { mine = m.WaitOne(waitMs); } catch (AbandonedMutexException) { mine = true; }
                if (!mine) return false;
                try { a(); } finally { m.ReleaseMutex(); }
                return true;
            }
        }

        public enum UserResult { Sent, Kept, HandedOver, Refused, NotSaved }
        const int SendWaitMs = 5000;

        /// <summary>Program version and on/off settings that go with a report the user writes. No names, no paths.</summary>
        public static string StatusText(string context)
        {
            var sb = new StringBuilder();
            if (!string.IsNullOrEmpty(context)) sb.Append("신고를 연 곳: ").Append(context).Append('\n');
            sb.Append("프로그램: SparkZip ").Append(Updater.CurrentText).Append('\n');
            sb.Append("Windows: ").Append(Environment.OSVersion.Version).Append(Environment.Is64BitOperatingSystem ? " (64비트)" : " (32비트)").Append('\n');
            sb.Append("설정: ").Append(Settings.StateText).Append('\n');
            sb.Append("최근 오류: ").Append(string.IsNullOrEmpty(Recent.LastFailure) ? "없음" : Recent.LastFailure);
            return Privacy.Clean(sb.ToString());
        }

        /// <summary>Stores what the user wrote and tries to send it now. Sent only when the server said it has it.</summary>
        public static UserResult SendUserReport(string text, string context, string serverBase, FixClient client, string enrollUrl, int timeoutMs = 5000)
        {
            text = (text ?? "").Trim();
            string summary = text.Length > 0 ? text.Replace("\r", " ").Replace("\n", " ") : "(설명 없이 보낸 신고)";
            string detail = text + "\n\n" + StatusText(context);
            // On disk first: whatever happens next, the report is not lost.
            string path = Save(Guid.NewGuid().ToString(), "operation", UserReport, summary, detail, Recent.Text);
            if (path == null) return UserResult.NotSaved;
            var result = UserResult.Kept;
            WithSendLock(SendWaitMs, () =>
            {
                // Gone already: the start-up sender of another window took it. Whether the server accepted it is not known here.
                if (!File.Exists(path)) { result = UserResult.HandedOver; return; }
                var refused = new List<string>();
                try
                {
                    if (SendPending(serverBase, client, enrollUrl, timeoutMs, path, refused) == 1) result = UserResult.Sent;
                    else if (refused.Count > 0) result = UserResult.Refused;
                }
                catch { }
            });
            return result;
        }

        /// <summary>Background send at start-up (any mode). Never shows anything.</summary>
        public static void SendPendingInBackground()
        {
            new Thread(() =>
            {
                try
                {
                    // Explorer starts one process per selected file: only one of them does this.
                    WithSendLock(0, () =>
                    {
                        OpLog.CollectAbandoned();
                        Tidy();
                        if (PendingCount > 0) SendPending(FixServer, FixClient.ForApp(), FixClient.EnrollUrl);
                    });
                }
                catch { }
            }) { IsBackground = true, Priority = ThreadPriority.BelowNormal }.Start();
        }
    }
}
