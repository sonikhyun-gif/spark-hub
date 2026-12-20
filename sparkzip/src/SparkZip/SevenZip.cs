using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace SparkZip
{
    /// <summary>One item inside an archive.</summary>
    public sealed class ArchiveEntry
    {
        public string Path;       // normalized: backslashes, no leading ".\"
        public string Raw;        // as stored in the archive (used as an extract filter)
        public long Size;
        public long PackedSize;
        public DateTime? Modified;
        public bool IsDir;
        public bool Encrypted;

        public string Name
        {
            get
            {
                int i = Path.LastIndexOf('\\');
                return i < 0 ? Path : Path.Substring(i + 1);
            }
        }
    }

    public sealed class ListResult
    {
        public List<ArchiveEntry> Entries = new List<ArchiveEntry>();
        public string Type;
        public bool HeadersEncrypted;
        public bool NeedsPassword;
        public int ExitCode;
        public string Error = "";
        public bool Ok { get { return ExitCode == 0 || (ExitCode == 1 && Entries.Count > 0); } }
    }

    public sealed class RunResult
    {
        public int ExitCode;
        public string Error = "";
        public bool Cancelled;
        public bool WrongPassword
        {
            get
            {
                return Error.IndexOf("Wrong password", StringComparison.OrdinalIgnoreCase) >= 0
                    || Error.IndexOf("Can not open encrypted archive", StringComparison.OrdinalIgnoreCase) >= 0
                    || Error.IndexOf("Cannot open encrypted archive", StringComparison.OrdinalIgnoreCase) >= 0;
            }
        }
        public bool Ok { get { return !Cancelled && (ExitCode == 0 || ExitCode == 1); } }
    }

    /// <summary>Thin wrapper over the bundled 7-Zip console (7z.exe + 7z.dll).</summary>
    public static class SevenZip
    {
        // Used when we do not know a password yet: makes 7z fail fast with "Wrong password"
        // instead of waiting for keyboard input.
        public const string NoPassword = "\u0001nopass\u0001";

        static string _exe;
        public static string ExePath
        {
            get
            {
                if (_exe != null) return _exe;
                string dir = AppDomain.CurrentDomain.BaseDirectory;
                string local = System.IO.Path.Combine(dir, "7z.exe");
                if (File.Exists(local) && File.Exists(System.IO.Path.Combine(dir, "7z.dll"))) return _exe = local;
                // Single-file setup / portable exe: unpack the embedded engine once per version.
                try
                {
                    string cache = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "SparkZip", "engine", typeof(SevenZip).Assembly.GetName().Version.ToString());
                    if (Embedded.WriteEngine(cache, false)) return _exe = System.IO.Path.Combine(cache, "7z.exe");
                }
                catch { }
                return _exe = local;
            }
        }

        public static bool Available { get { return File.Exists(ExePath); } }

        public static string Quote(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"', '\n' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            int bs = 0;
            foreach (char ch in arg)
            {
                if (ch == '\\') { bs++; continue; }
                if (ch == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); bs = 0; continue; }
                sb.Append('\\', bs); bs = 0; sb.Append(ch);
            }
            sb.Append('\\', bs * 2);
            sb.Append('"');
            return sb.ToString();
        }

        public static string Join(IEnumerable<string> args)
        {
            var sb = new StringBuilder();
            foreach (var a in args) { if (sb.Length > 0) sb.Append(' '); sb.Append(Quote(a)); }
            return sb.ToString();
        }

        static string ForLog(IEnumerable<string> args)
        {
            var masked = new List<string>();
            foreach (var a in args) masked.Add(a.StartsWith("-p", StringComparison.Ordinal) && a.Length > 2 ? "-p***" : a);
            return Join(masked);
        }

        static Process Start(IEnumerable<string> args, string workDir, bool binaryStdout, bool redirectStdin)
        {
            OpLog.W("7z " + ForLog(args) + "   (in " + workDir + ")");
            var psi = new ProcessStartInfo(ExePath, Join(args))
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                WorkingDirectory = workDir ?? Environment.CurrentDirectory,
            };
            if (!binaryStdout) psi.StandardOutputEncoding = new UTF8Encoding(false);
            psi.StandardErrorEncoding = new UTF8Encoding(false);
            var p = Process.Start(psi);
            if (!redirectStdin) { try { p.StandardInput.Close(); } catch { } }
            return p;
        }

        static readonly Regex PercentRx = new Regex(@"(\d{1,3})%", RegexOptions.Compiled);

        /// <summary>Reads a progress stream (7z -bsp) char by char and reports percentages.</summary>
        static void PumpProgress(TextReader reader, Action<int, string> progress, StringBuilder captured)
        {
            var line = new StringBuilder();
            int c;
            while ((c = reader.Read()) >= 0)
            {
                char ch = (char)c;
                if (ch == '\b' || ch == '\r' || ch == '\n')
                {
                    if (line.Length > 0)
                    {
                        string s = line.ToString();
                        var m = PercentRx.Match(s);
                        if (m.Success && progress != null)
                        {
                            int pct = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                            string rest = s.Substring(m.Index + m.Length).Trim();
                            // "12% 34 - folder\file.txt" -> "folder\file.txt"
                            int dash = rest.IndexOf(" - ", StringComparison.Ordinal);
                            string file = dash >= 0 ? rest.Substring(dash + 3) : (rest.StartsWith("- ") ? rest.Substring(2) : "");
                            progress(Math.Min(100, pct), file);
                        }
                        else if (captured != null && s.Trim().Length > 0 && !m.Success) captured.AppendLine(s.Trim());
                        line.Clear();
                    }
                    continue;
                }
                line.Append(ch);
            }
            if (line.Length > 0 && captured != null) captured.AppendLine(line.ToString().Trim());
        }

        static void Kill(Process p)
        {
            try { if (!p.HasExited) p.Kill(); } catch { }
        }

        /// <summary>Runs 7z with progress (-bsp1) and returns the exit code and error text.</summary>
        public static RunResult Run(List<string> args, string workDir, Action<int, string> progress, CancellationToken ct)
        {
            var full = new List<string>(args.Count + 4);
            full.Add(args[0]);
            full.AddRange(new[] { "-bsp1", "-bso0", "-bse2", "-sccUTF-8" });
            full.AddRange(args.GetRange(1, args.Count - 1));
            var res = new RunResult();
            using (var p = Start(full, workDir, false, false))
            {
                var err = new StringBuilder();
                var errThread = new Thread(() => { try { err.Append(p.StandardError.ReadToEnd()); } catch { } }) { IsBackground = true };
                errThread.Start();
                var outText = new StringBuilder();
                var outThread = new Thread(() => { try { PumpProgress(p.StandardOutput, progress, outText); } catch { } }) { IsBackground = true };
                outThread.Start();
                using (ct.Register(() => Kill(p)))
                {
                    p.WaitForExit();
                    outThread.Join(2000);
                    errThread.Join(2000);
                }
                res.ExitCode = p.ExitCode;
                res.Cancelled = ct.IsCancellationRequested;
                res.Error = (err.ToString() + "\n" + outText.ToString()).Trim();
            }
            OpLog.W("exit " + res.ExitCode + (res.Cancelled ? " (cancelled)" : "") + (res.Error.Length > 0 ? "\n" + res.Error : ""));
            return res;
        }

        /// <summary>
        /// Runs "7z ... -so" piped into "7z ... -si" (used for .tar.gz style archives).
        /// Progress comes from the first process (-bsp2 on stderr).
        /// </summary>
        public static RunResult RunPiped(List<string> producer, string producerDir, List<string> consumer, string consumerDir,
            Action<int, string> progress, CancellationToken ct, StringBuilder consumerOut = null)
        {
            var a = new List<string> { producer[0], "-bsp2", "-bse2", "-sccUTF-8" };
            a.AddRange(producer.GetRange(1, producer.Count - 1));
            var b = consumerOut == null
                ? new List<string> { consumer[0], "-bsp0", "-bso0", "-bse2", "-sccUTF-8" }
                : new List<string> { consumer[0], "-bse2", "-sccUTF-8" };
            b.AddRange(consumer.GetRange(1, consumer.Count - 1));
            var res = new RunResult();
            using (var p1 = Start(a, producerDir, true, false))
            using (var p2 = Start(b, consumerDir, false, true))
            {
                var err1 = new StringBuilder();
                var err2 = new StringBuilder();
                var t1 = new Thread(() => { try { PumpProgress(p1.StandardError, progress, err1); } catch { } }) { IsBackground = true };
                var t2 = new Thread(() => { try { err2.Append(p2.StandardError.ReadToEnd()); } catch { } }) { IsBackground = true };
                var t3 = new Thread(() => { try { string o = p2.StandardOutput.ReadToEnd(); if (consumerOut != null) consumerOut.Append(o); } catch { } }) { IsBackground = true };
                var pump = new Thread(() =>
                {
                    try
                    {
                        var src = p1.StandardOutput.BaseStream;
                        var dst = p2.StandardInput.BaseStream;
                        var buf = new byte[1 << 20];
                        int n;
                        while ((n = src.Read(buf, 0, buf.Length)) > 0) dst.Write(buf, 0, n);
                    }
                    catch { }
                    finally { try { p2.StandardInput.Close(); } catch { } }
                }) { IsBackground = true };
                t1.Start(); t2.Start(); t3.Start(); pump.Start();
                using (ct.Register(() => { Kill(p1); Kill(p2); }))
                {
                    p1.WaitForExit();
                    pump.Join();
                    p2.WaitForExit();
                    t1.Join(2000); t2.Join(2000); t3.Join(2000);
                }
                res.Cancelled = ct.IsCancellationRequested;
                res.ExitCode = Math.Max(p1.ExitCode, p2.ExitCode);
                res.Error = (err1.ToString() + "\n" + err2.ToString()).Trim();
            }
            OpLog.W("pipe exit " + res.ExitCode + (res.Cancelled ? " (cancelled)" : "") + (res.Error.Length > 0 ? "\n" + res.Error : ""));
            return res;
        }

        /// <summary>Lists archive contents with "7z l -slt".</summary>
        public static ListResult List(string archive, string password, string forceType = null)
        {
            var args = new List<string> { "l", "-slt", "-sccUTF-8", "-bse1" };
            args.Add("-p" + (password ?? NoPassword));
            if (forceType != null) args.Add("-t" + forceType);
            args.Add("--");
            args.Add(archive);
            var r = new ListResult();
            string output;
            using (var p = Start(args, System.IO.Path.GetDirectoryName(archive), false, false))
            {
                var err = new StringBuilder();
                var et = new Thread(() => { try { err.Append(p.StandardError.ReadToEnd()); } catch { } }) { IsBackground = true };
                et.Start();
                output = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
                et.Join(2000);
                r.ExitCode = p.ExitCode;
                r.Error = err.ToString();
            }
            ParseSlt(output, r);
            OpLog.W("list exit " + r.ExitCode + ", " + r.Entries.Count + " entries, type " + r.Type + (r.Error.Trim().Length > 0 ? "\n" + r.Error.Trim() : ""));
            if (output.IndexOf("Can not open encrypted archive", StringComparison.OrdinalIgnoreCase) >= 0
                || output.IndexOf("Cannot open encrypted archive", StringComparison.OrdinalIgnoreCase) >= 0
                || r.Error.IndexOf("Wrong password", StringComparison.OrdinalIgnoreCase) >= 0
                || output.IndexOf("Wrong password", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                r.HeadersEncrypted = r.Entries.Count == 0;
                r.NeedsPassword = true;
            }
            foreach (var e in r.Entries) if (e.Encrypted) { r.NeedsPassword = true; break; }
            if (r.ExitCode != 0 && r.Error.Trim().Length == 0)
            {
                // Pull the error lines out of stdout (we used -bse1).
                var sb = new StringBuilder();
                foreach (var line in output.Split('\n'))
                {
                    var t = line.Trim();
                    if (t.StartsWith("ERROR", StringComparison.OrdinalIgnoreCase) || t.IndexOf("Can not open", StringComparison.OrdinalIgnoreCase) >= 0
                        || t.IndexOf("Cannot open", StringComparison.OrdinalIgnoreCase) >= 0 || t.IndexOf("Wrong password", StringComparison.OrdinalIgnoreCase) >= 0)
                        sb.AppendLine(t);
                }
                r.Error = sb.ToString();
            }
            return r;
        }

        /// <summary>Lists the tar inside a .tar.gz / .tgz / .tar.xz ... through a pipe.</summary>
        public static ListResult ListCompound(string archive)
        {
            var sb = new StringBuilder();
            var rr = RunPiped(new List<string> { "x", "-so", "--", archive }, System.IO.Path.GetDirectoryName(archive),
                new List<string> { "l", "-slt", "-si", "-ttar" }, System.IO.Path.GetDirectoryName(archive), null, CancellationToken.None, sb);
            var r = new ListResult { ExitCode = rr.ExitCode, Error = rr.Error };
            ParseSlt(sb.ToString(), r);
            r.Type = "tar";
            return r;
        }

        static void ParseSlt(string output, ListResult r)
        {
            var lines = output.Replace("\r", "").Split('\n');
            int i = 0;
            // Archive header block ends at the "----------" separator.
            for (; i < lines.Length; i++)
            {
                if (lines[i].StartsWith("Type = ", StringComparison.Ordinal) && r.Type == null) r.Type = lines[i].Substring(7).Trim();
                if (lines[i].StartsWith("----------", StringComparison.Ordinal)) { i++; break; }
            }
            ArchiveEntry cur = null;
            for (; i < lines.Length; i++)
            {
                string line = lines[i];
                if (line.Length == 0) { if (cur != null) { r.Entries.Add(cur); cur = null; } continue; }
                int eq = line.IndexOf(" = ", StringComparison.Ordinal);
                string key, val;
                if (eq < 0)
                {
                    if (line.EndsWith(" =", StringComparison.Ordinal)) { key = line.Substring(0, line.Length - 2); val = ""; }
                    else continue;
                }
                else { key = line.Substring(0, eq); val = line.Substring(eq + 3); }
                if (key == "Path") { if (cur != null) r.Entries.Add(cur); cur = new ArchiveEntry { Path = val }; continue; }
                if (cur == null) continue;
                switch (key)
                {
                    case "Size": long.TryParse(val, out cur.Size); break;
                    case "Packed Size": long.TryParse(val, out cur.PackedSize); break;
                    case "Folder": if (val == "+") cur.IsDir = true; break;
                    case "Attributes": if (val.StartsWith("D", StringComparison.Ordinal)) cur.IsDir = true; break;
                    case "Encrypted": cur.Encrypted = val == "+"; break;
                    case "Modified":
                        DateTime dt;
                        string v = val.Length > 19 ? val.Substring(0, 19) : val;
                        if (DateTime.TryParseExact(v, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out dt)) cur.Modified = dt;
                        break;
                }
            }
            if (cur != null) r.Entries.Add(cur);
            foreach (var e in r.Entries)
            {
                e.Raw = e.Path;
                string p = e.Path.Replace('/', '\\');
                while (p.StartsWith(".\\", StringComparison.Ordinal)) p = p.Substring(2);
                e.Path = p.TrimStart('\\').TrimEnd('\\');
                if (e.Path == ".") e.Path = "";
            }
            r.Entries.RemoveAll(e => string.IsNullOrEmpty(e.Path));
        }
    }
}
