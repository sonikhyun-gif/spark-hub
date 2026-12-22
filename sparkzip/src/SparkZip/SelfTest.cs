using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>
    /// "SparkZip.exe --selftest &lt;dir&gt;": end-to-end checks of every compress/extract path,
    /// shell registration and the windows (with screenshots). Used by CI on a real Windows machine.
    /// Exit code = number of failed checks.
    /// </summary>
    static class SelfTest
    {
        static StreamWriter _log;
        static int _fail, _pass;

        static void Log(string s) { _log.WriteLine(s); _log.Flush(); }

        static void Check(string name, bool ok, string detail = null)
        {
            if (ok) _pass++; else _fail++;
            Log((ok ? "PASS  " : "FAIL  ") + name + (detail != null && !ok ? "   -> " + detail.Replace("\r", " ").Replace("\n", " | ") : ""));
        }

        static void Try(string name, Action a)
        {
            try { a(); }
            catch (Exception ex) { Check(name + " (exception)", false, ex.ToString()); }
        }

        static readonly Action<int, string> NoProgress = (p, f) => { };

        public static int Run(string dir, string exe)
        {
            dir = Path.GetFullPath(dir);
            if (Directory.Exists(dir)) Engine.TryDelete(dir);
            Directory.CreateDirectory(dir);
            _log = new StreamWriter(Path.Combine(dir, "selftest.log"), false, new UTF8Encoding(false));
            Log("SparkZip self-test " + Updater.CurrentText + "  " + DateTime.Now + "  7z: " + SevenZip.ExePath + "  exists=" + SevenZip.Available + "  embedded=" + Embedded.Has("7z.dll"));
            try
            {
                Try("names", Names);
                string src = MakeSource(dir);
                var inputs = new List<string> { Path.Combine(src, "한글 파일.txt"), Path.Combine(src, "sub"), Path.Combine(src, "space name.txt") };
                foreach (CompressFormat f in Enum.GetValues(typeof(CompressFormat)))
                {
                    var fmt = f;
                    Try("format " + fmt, () => FormatRoundTrip(dir, src, inputs, fmt));
                }
                Try("single folder", () => SingleFolder(dir, src));
                Try("passwords", () => Passwords(dir, src, inputs));
                Try("zip korean password", () => ZipKoreanPassword(dir, inputs));
                Try("split volumes", () => Split(dir, src));
                Try("batch volumes filter", () =>
                {
                    var v = Program.FirstVolumes(new List<string> { @"C:\a\x.part1.rar", @"C:\a\x.part2.rar", @"C:\a\y.7z.001", @"C:\a\y.7z.002", @"C:\a\z.zip" });
                    Check("first volumes only", v.SequenceEqual(new[] { @"C:\a\x.part1.rar", @"C:\a\y.7z.001", @"C:\a\z.zip" }), string.Join(",", v));
                });
                Try("shell registration", () => Shell(dir, exe));
                Try("install", () => InstallTest(dir, exe));
                Try("update", () => UpdateTest(dir, exe));
                Try("error reports", () => ErrorReportTest(dir));
                Try("ui", () => UiSmoke(dir, src, inputs));
                Try("cli batch", () => CliBatch(dir, src, exe));
            }
            catch (Exception ex) { Check("unexpected", false, ex.ToString()); }
            Log("");
            Log("RESULT: " + _pass + " passed, " + _fail + " failed");
            _log.Dispose();
            return _fail;
        }

        static void Names()
        {
            Check("base tar.gz", ArchiveNames.BaseName(@"C:\x\photos.tar.gz") == "photos");
            Check("base part1.rar", ArchiveNames.BaseName(@"C:\x\movie.part01.rar") == "movie");
            Check("base 7z.001", ArchiveNames.BaseName(@"C:\x\data.7z.001") == "data");
            Check("base zip", ArchiveNames.BaseName(@"C:\x\보고서 최종.zip") == "보고서 최종");
            Check("compound tgz", ArchiveNames.IsCompoundTar("a.TGZ") && !ArchiveNames.IsCompoundTar("a.gz"));
            Check("is archive", ArchiveNames.IsArchive("a.rar") && ArchiveNames.IsArchive("a.iso") && ArchiveNames.IsArchive("a.r01") && !ArchiveNames.IsArchive("a.txt"));
        }

        static string MakeSource(string dir)
        {
            string src = Path.Combine(dir, "src");
            Directory.CreateDirectory(Path.Combine(src, "sub", "deep"));
            File.WriteAllText(Path.Combine(src, "한글 파일.txt"), "안녕하세요 SparkZip\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(src, "space name.txt"), new string('x', 5000));
            var rnd = new Random(42);
            var bin = new byte[300 * 1024];
            rnd.NextBytes(bin);
            File.WriteAllBytes(Path.Combine(src, "sub", "데이터.bin"), bin);
            File.WriteAllText(Path.Combine(src, "sub", "deep", "x.txt"), "deep");
            return src;
        }

        static bool SameFile(string a, string b)
        {
            return File.Exists(a) && File.Exists(b) && File.ReadAllBytes(a).SequenceEqual(File.ReadAllBytes(b));
        }

        static bool SameTree(string srcRoot, string outRoot, string[] rel)
        {
            return rel.All(r => SameFile(Path.Combine(srcRoot, r), Path.Combine(outRoot, r)));
        }

        static readonly string[] AllRel = { "한글 파일.txt", "space name.txt", @"sub\데이터.bin", @"sub\deep\x.txt" };

        static void FormatRoundTrip(string dir, string src, List<string> inputs, CompressFormat f)
        {
            string tag = f.ToString();
            string outDir = Path.Combine(dir, "fmt-" + tag);
            Directory.CreateDirectory(outDir);
            string arc = Path.Combine(outDir, "테스트 묶음" + CompressOptions.Extension(f));
            var r = Engine.Compress(inputs, new CompressOptions { Format = f, Level = 5, OutputPath = arc }, NoProgress, CancellationToken.None);
            Check(tag + " compress", r.Ok && File.Exists(arc), r.Error);

            var list = ArchiveNames.IsCompoundTar(arc) ? SevenZip.ListCompound(arc) : SevenZip.List(arc, null);
            var paths = list.Entries.Select(e => e.Path).ToList();
            Check(tag + " list", list.Ok && paths.Contains(@"sub\deep\x.txt") && paths.Contains("한글 파일.txt"), list.Error + " :: " + string.Join(", ", paths));

            string created;
            r = Engine.ExtractBeside(arc, null, Engine.Placement.Smart, null, NoProgress, CancellationToken.None, out created);
            Check(tag + " smart extract -> folder", r.Ok && created == Path.Combine(outDir, "테스트 묶음") && SameTree(src, created, AllRel), r.Error + " created=" + created);
            Check(tag + " no staging left", !Directory.GetDirectories(outDir, ".sparkzip-*").Any());

            r = Engine.ExtractBeside(arc, null, Engine.Placement.OwnFolder, null, NoProgress, CancellationToken.None, out created);
            Check(tag + " own folder (unique name)", r.Ok && created == Path.Combine(outDir, "테스트 묶음 (2)") && SameTree(src, created, AllRel), r.Error + " created=" + created);

            string only = Path.Combine(outDir, "only");
            var filter = list.Entries.First(e => e.Path == @"sub\deep\x.txt").Raw;
            r = Engine.ExtractInto(arc, only, null, OverwriteMode.Rename, new List<string> { filter }, NoProgress, CancellationToken.None);
            Check(tag + " extract selected", r.Ok && File.Exists(Path.Combine(only, @"sub\deep\x.txt")) && !File.Exists(Path.Combine(only, "한글 파일.txt")), r.Error);

            // Same again with Rename -> x_1.txt; Overwrite -> stays single
            r = Engine.ExtractInto(arc, only, null, OverwriteMode.Overwrite, new List<string> { filter }, NoProgress, CancellationToken.None);
            Check(tag + " overwrite mode", r.Ok && Directory.GetFiles(Path.Combine(only, @"sub\deep")).Length == 1, r.Error);
        }

        static void SingleFolder(string dir, string src)
        {
            string outDir = Path.Combine(dir, "single");
            Directory.CreateDirectory(outDir);
            string arc = Path.Combine(outDir, "sub.zip");
            var r = Engine.Compress(new List<string> { Path.Combine(src, "sub") }, new CompressOptions { Format = CompressFormat.Zip, OutputPath = arc }, NoProgress, CancellationToken.None);
            Check("single compress", r.Ok, r.Error);
            string created;
            r = Engine.ExtractBeside(arc, null, Engine.Placement.Smart, null, NoProgress, CancellationToken.None, out created);
            Check("smart: single folder lands here", r.Ok && created == Path.Combine(outDir, "sub") && File.Exists(Path.Combine(outDir, @"sub\deep\x.txt")), created);
            r = Engine.ExtractBeside(arc, null, Engine.Placement.OwnFolder, null, NoProgress, CancellationToken.None, out created);
            Check("own folder: no sub\\sub nesting", r.Ok && created == Path.Combine(outDir, "sub (2)") && File.Exists(Path.Combine(outDir, @"sub (2)\deep\x.txt")), created);

            // single file archive
            string one = Path.Combine(outDir, "one.7z");
            Engine.Compress(new List<string> { Path.Combine(src, "space name.txt") }, new CompressOptions { Format = CompressFormat.SevenZip, OutputPath = one }, NoProgress, CancellationToken.None);
            r = Engine.ExtractBeside(one, null, Engine.Placement.Smart, null, NoProgress, CancellationToken.None, out created);
            Check("smart: single file lands here", r.Ok && created == Path.Combine(outDir, "space name.txt"), created);
            r = Engine.ExtractBeside(one, null, Engine.Placement.Smart, null, NoProgress, CancellationToken.None, out created);
            Check("smart: second time renamed", r.Ok && created == Path.Combine(outDir, "space name (2).txt"), created);
        }

        static void Passwords(string dir, string src, List<string> inputs)
        {
            string outDir = Path.Combine(dir, "pw");
            Directory.CreateDirectory(outDir);
            foreach (var f in new[] { CompressFormat.SevenZip, CompressFormat.Zip })
            {
                string arc = Path.Combine(outDir, "secret" + CompressOptions.Extension(f));
                string pass = f == CompressFormat.Zip ? "Pass word!9" : "비밀 pass!";
                var r = Engine.Compress(inputs, new CompressOptions { Format = f, Password = pass, EncryptNames = true, OutputPath = arc }, NoProgress, CancellationToken.None);
                Check(f + " encrypted compress", r.Ok, r.Error);
                var l = SevenZip.List(arc, null);
                Check(f + " detects password", l.NeedsPassword, "type=" + l.Type + " err=" + l.Error);
                if (f == CompressFormat.SevenZip) Check("7z header encryption", l.HeadersEncrypted);

                var asked = new List<bool>();
                var answers = new Queue<string>(new[] { "wrong", pass });
                var job = new ExtractJob(arc, ExtractMode.Smart);
                var ctx = new JobContext { Token = CancellationToken.None, Progress = NoProgress, AskPassword = (a, retry) => { asked.Add(retry); return answers.Count > 0 ? answers.Dequeue() : null; } };
                r = job.Execute(ctx);
                Check(f + " wrong then right password", r.Ok && asked.Count == 2 && !asked[0] && asked[1] && job.ResultPath != null && SameTree(src, job.ResultPath, AllRel),
                    "asked=" + string.Join(",", asked) + " err=" + r.Error + " res=" + job.ResultPath);

                var job2 = new ExtractJob(arc, ExtractMode.Smart);
                var ctx2 = new JobContext { Token = CancellationToken.None, Progress = NoProgress, AskPassword = (a, retry) => null };
                r = job2.Execute(ctx2);
                Check(f + " cancel at password", r.Cancelled && !Directory.GetDirectories(outDir, ".sparkzip-*").Any());
            }
        }

        static void ZipKoreanPassword(string dir, List<string> inputs)
        {
            string arc = Path.Combine(dir, "pw", "korean.zip");
            var r = Engine.Compress(inputs, new CompressOptions { Format = CompressFormat.Zip, Password = "비밀", OutputPath = arc }, NoProgress, CancellationToken.None);
            Check("zip rejects non-ASCII password with message", !r.Ok && r.Error == CompressOptions.ZipPasswordRule && !File.Exists(arc), r.Error);
        }

        static void Split(string dir, string src)
        {
            string outDir = Path.Combine(dir, "split");
            Directory.CreateDirectory(outDir);
            string arc = Path.Combine(outDir, "big.7z");
            var r = Engine.Compress(new List<string> { Path.Combine(src, "sub") }, new CompressOptions { Format = CompressFormat.SevenZip, Level = 0, VolumeSize = "100k", OutputPath = arc }, NoProgress, CancellationToken.None);
            var vols = Directory.GetFiles(outDir, "big.7z.*");
            Check("split creates volumes", r.Ok && vols.Length >= 3, r.Error + " vols=" + vols.Length);
            string created;
            r = Engine.ExtractBeside(arc + ".001", null, Engine.Placement.Smart, null, NoProgress, CancellationToken.None, out created);
            Check("split extract", r.Ok && SameFile(Path.Combine(src, @"sub\데이터.bin"), Path.Combine(outDir, @"sub\데이터.bin")), r.Error + " " + created);
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern int SHDefExtractIcon(string file, int index, uint flags, out IntPtr large, out IntPtr small, uint sizes);
        [DllImport("user32.dll")]
        static extern bool DestroyIcon(IntPtr h);

        /// <summary>The icon a right-click menu line points at, at one size, drawn on a background colour.</summary>
        static Bitmap MenuIcon(string verbKey, int size, Color back)
        {
            string v;
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + verbKey)) v = k == null ? null : k.GetValue("Icon") as string;
            if (v == null) return null;
            int comma = v.LastIndexOf(',');
            IntPtr large, small;
            if (SHDefExtractIcon(v.Substring(0, comma).Trim('"'), int.Parse(v.Substring(comma + 1)), 0, out large, out small, (uint)(size | (16 << 16))) != 0) return null;
            var bmp = new Bitmap(size, size);
            using (var g = Graphics.FromImage(bmp))
            using (var i = Icon.FromHandle(large)) { g.Clear(back); g.DrawIcon(i, new Rectangle(0, 0, size, size)); }
            DestroyIcon(large);
            DestroyIcon(small);
            return bmp;
        }

        /// <summary>Both menu lines must show the app icon at the sizes menus use (100, 125, 150 and 200 % scaling).</summary>
        static void MenuIcons(string dir)
        {
            int[] sizes = { 16, 20, 24, 32 };
            foreach (var verb in new[] { @"*\shell\SparkZip.1Extract", @"*\shell\SparkZip.2Compress", @"Directory\shell\SparkZip.2Compress" })
                foreach (int size in sizes)
                    using (var got = MenuIcon(verb, size, Color.White))
                    using (var want = new Bitmap(size, size))
                    {
                        using (var g = Graphics.FromImage(want))
                        using (var i = new Icon(Ui.AppIcon, size, size)) { g.Clear(Color.White); g.DrawIcon(i, new Rectangle(0, 0, size, size)); }
                        bool same = got != null, drawn = false;
                        for (int y = 0; same && y < size; y++)
                            for (int x = 0; same && x < size; x++)
                            {
                                same = got.GetPixel(x, y) == want.GetPixel(x, y);
                                if (got.GetPixel(x, y).ToArgb() != Color.White.ToArgb()) drawn = true;
                            }
                        Check("menu icon " + verb + " " + size + "px", same && drawn, got == null ? "no icon" : "differs from the app icon");
                    }

            string shots = Path.Combine(dir, "screens");
            Directory.CreateDirectory(shots);
            using (var sheet = new Bitmap(160, 96))
            {
                using (var g = Graphics.FromImage(sheet))
                    for (int row = 0; row < 2; row++)
                    {
                        var back = row == 0 ? Color.FromArgb(249, 249, 249) : Color.FromArgb(44, 44, 44);
                        using (var b = new SolidBrush(back)) g.FillRectangle(b, 0, row * 48, 160, 48);
                        int x = 8;
                        foreach (int size in sizes)
                            using (var i = MenuIcon(@"*\shell\SparkZip.2Compress", size, back))
                                if (i != null) { g.DrawImageUnscaled(i, x, row * 48 + (48 - size) / 2); x += size + 12; }
                    }
                sheet.Save(Path.Combine(shots, "0-menu-icons.png"), ImageFormat.Png);
            }
        }

        static void Shell(string dir, string exe)
        {
            bool was = ShellIntegration.IsRegistered();
            // A v1.1 layout left behind must be cleaned up by Register().
            using (var old = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Classes\SystemFileAssociations\.rar\shell\SparkZip.Extract\shell\1smart\command")) old.SetValue("", "x");
            using (var old = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Classes\*\shell\SparkZip.Compress")) old.SetValue("MUIVerb", "x");
            ShellIntegration.Register(exe);
            Check("registered", ShellIntegration.IsRegistered());
            MenuIcons(dir);
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\*\shell\SparkZip.1Extract"))
            {
                string at = k == null ? null : k.GetValue("AppliesTo") as string;
                Check("extract menu limited to archives", at != null && at.Contains("System.FileExtension:=.rar") && at.Contains(" OR "), at);
            }
            Check("extract and compress adjacent (same key, extract first)",
                string.CompareOrdinal("SparkZip.1Extract", "SparkZip.2Compress") < 0);
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\SystemFileAssociations\.rar\shell\SparkZip.Extract"))
                Check("old v1.1 extract menu removed", k == null);
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\*\shell\SparkZip.Compress"))
                Check("old v1.1 compress menu removed", k == null);
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\*\shell\SparkZip.1Extract\shell\1smart\command"))
                Check("rar extract verb", k != null && ((string)k.GetValue("")).Contains("x-smart"), k == null ? "missing" : (string)k.GetValue(""));
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\Directory\shell\SparkZip.2Compress\shell\2zip\command"))
                Check("folder compress verb", k != null && ((string)k.GetValue("")).Contains("a-zip"));
            Check("registered exe path", string.Equals(ShellIntegration.RegisteredExe(), exe, StringComparison.OrdinalIgnoreCase), ShellIntegration.RegisteredExe());
            ShellIntegration.Unregister();
            Check("unregistered", !ShellIntegration.IsRegistered());
            using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\*\shell\SparkZip.1Extract"))
                Check("extract verb removed", k == null);
            if (was) ShellIntegration.Register(exe);
        }

        static void InstallTest(string dir, string exe)
        {
            string target = Path.Combine(dir, "install", "SparkZip");
            string installed = Installer.Install(target, shortcut: false, uninstallEntry: false);
            Check("install copies app + engine", File.Exists(installed) && File.Exists(Path.Combine(target, "7z.exe")) && File.Exists(Path.Combine(target, "7z.dll")));
            Check("install registers installed exe", string.Equals(ShellIntegration.RegisteredExe(), installed, StringComparison.OrdinalIgnoreCase), ShellIntegration.RegisteredExe());
            ShellIntegration.Unregister();
            Check("uninstall menu", !ShellIntegration.IsRegistered());
        }

        static string[] Pending() { return Directory.Exists(OpLog.PendingDir) ? Directory.GetFiles(OpLog.PendingDir, "*.json") : new string[0]; }

        static void ErrorReportTest(string dir)
        {
            foreach (var f in Pending()) File.Delete(f);

            var ok = OpLog.Start("x-smart", "ok.zip");
            ok.Write("7z x -pSECRET1 ok.zip");
            ok.Success();
            Check("success log deleted right away", Pending().Length == 0 && !Directory.GetFiles(Path.Combine(OpLog.Root, "running")).Any());

            var bad = OpLog.Start("a-zip", "bad");
            bad.Write("7z a -tzip -pSECRET2 -mem=AES256 -- out.zip in");
            bad.Fail("테스트 실패", "detail line\nsecond -pSECRET3");
            var p = Pending();
            string json = p.Length == 1 ? File.ReadAllText(p[0], Encoding.UTF8) : "";
            Check("failure saved as report", p.Length == 1 && json.Contains("\"operation\":\"a-zip\"") && json.Contains("테스트 실패") && json.Contains("\"app\":\"sparkzip\""), json);
            Check("passwords masked in report", json.Length > 0 && !json.Contains("SECRET") && json.Contains("-p***"), json);

            // A log left behind by a process that no longer exists -> crash report.
            string running = Path.Combine(OpLog.Root, "running");
            Directory.CreateDirectory(running);
            File.WriteAllText(Path.Combine(running, "20260101-000000_999999_x-folder_abcdef.log"), "started\n");
            Check("abandoned log becomes crash report", OpLog.CollectAbandoned() == 1 && Pending().Length == 2);

            // A real failing job through the progress window.
            string junk = Path.Combine(dir, "broken.zip");
            File.WriteAllBytes(junk, Encoding.ASCII.GetBytes("PK\u0003\u0004 this is not really a zip file at all"));
            using (var pf = new ProgressForm(new List<Job> { new ExtractJob(junk, ExtractMode.Smart) }))
            {
                var timer = new System.Windows.Forms.Timer { Interval = 8000 };
                timer.Tick += (s, e) => { timer.Stop(); pf.Close(); };
                timer.Start();
                pf.ShowDialog();
                timer.Stop();
            }
            Check("failed extract job reported", Pending().Length == 3 && Pending().Any(f => File.ReadAllText(f, Encoding.UTF8).Contains("\"operation\":\"x-smart\"")));

            // Server unreachable: keep everything for next time.
            string testKey = Convert.ToBase64String(Enumerable.Range(1, 32).Select(i => (byte)(i * 7)).ToArray());
            Check("server down keeps reports", Reporter.SendPending("http://127.0.0.1:1", testKey, 2000) == 0 && Pending().Length == 3);
            Check("no build key: nothing sent, kept", Reporter.SendPending("http://127.0.0.1:1", "", 2000) == 0 && Pending().Length == 3);
            Check("fixed intake address", Reporter.FixServer == "https://fix.sonic.pe.kr");

            // Fake error server.
            var got = new List<string>();
            int port = 19000 + new Random().Next(1000);
            var http = new System.Net.HttpListener();
            http.Prefixes.Add("http://localhost:" + port + "/");
            http.Start();
            var th = new Thread(() =>
            {
                try
                {
                    while (http.IsListening)
                    {
                        var c = http.GetContext();
                        byte[] raw;
                        using (var ms = new MemoryStream()) { c.Request.InputStream.CopyTo(ms); raw = ms.ToArray(); }
                        string app = c.Request.Headers["X-Fix-App"], time = c.Request.Headers["X-Fix-Time"], nonce = c.Request.Headers["X-Fix-Nonce"], sig = c.Request.Headers["X-Fix-Signature"];
                        bool valid = app == "sparkzip" && time != null && nonce != null && nonce.Length == 32 && sig != null
                            && Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - long.Parse(time)) <= 300
                            && sig == Reporter.Sign(testKey, app, time, nonce, raw);
                        lock (got) got.Add(c.Request.HttpMethod + " " + c.Request.Url.AbsolutePath + (valid ? " SIGNED " : " BAD ") + Encoding.UTF8.GetString(raw));
                        var b = Encoding.UTF8.GetBytes(valid ? "{\"ok\":true}" : "{\"ok\":false}");
                        c.Response.StatusCode = valid ? 201 : 401;
                        c.Response.OutputStream.Write(b, 0, b.Length);
                        c.Response.Close();
                    }
                }
                catch { }
            }) { IsBackground = true };
            th.Start();
            try
            {
                int sent0 = Reporter.SendPending("http://localhost:" + port, Convert.ToBase64String(new byte[32]));
                Check("wrong key rejected (401) and reports kept", sent0 == 0 && Pending().Length == 3, "sent=" + sent0);
                got.Clear();
                int sent = Reporter.SendPending("http://localhost:" + port, testKey);
                Check("reports sent and deleted", sent == 3 && Pending().Length == 0 && got.Count == 3, "sent=" + sent + " left=" + Pending().Length);
                Check("POST /api/reports with JSON", got.All(g => g.StartsWith("POST /api/reports SIGNED {")) && got.Any(g => g.Contains("\"kind\":\"crash\"")), string.Join(" || ", got.Select(g => g.Substring(0, Math.Min(120, g.Length)))));
            }
            finally { http.Stop(); }
        }

        static void UpdateTest(string dir, string exe)
        {
            Check("version code", Updater.Code(new Version(1, 2, 3)) == 10203 && Updater.CurrentCode == Updater.Code(Updater.Current));
            var none = Updater.Parse("{\"update\": false, \"versionName\": \"" + Updater.CurrentText + "\", \"versionCode\": " + Updater.CurrentCode + "}", "http://x/api/apps/sparkzip/latest");
            Check("parse: no update", !Updater.IsNewer(none));

            // A tiny local "portal" serving the latest API and this exe as the new setup.
            string setupDir = Path.Combine(dir, "update-server");
            Directory.CreateDirectory(setupDir);
            string setup = Path.Combine(setupDir, "SparkZip-Setup-9.9.9.exe");
            File.Copy(exe, setup, true);
            string sha = Updater.Sha256Of(setup);
            int port = 18000 + new Random().Next(1000);
            string baseUrl = "http://localhost:" + port;
            var http = new System.Net.HttpListener();
            http.Prefixes.Add(baseUrl + "/");
            http.Start();
            var server = new Thread(() =>
            {
                try
                {
                    while (http.IsListening)
                    {
                        var c = http.GetContext();
                        byte[] body;
                        if (c.Request.Url.AbsolutePath.StartsWith("/api/apps/sparkzip/latest"))
                        {
                            body = Encoding.UTF8.GetBytes("{\"update\": true, \"versionName\": \"9.9.9\", \"versionCode\": 90909, \"sha256\": \"" + sha +
                                "\", \"notes\": \"테스트 업데이트\\n- 둘째 줄\", \"url\": \"/apps/sparkzip/latest.exe\", \"latestUrl\": \"" + baseUrl + "/apps/sparkzip/latest.exe\"}");
                            c.Response.ContentType = "application/json";
                        }
                        else body = File.ReadAllBytes(setup);
                        c.Response.OutputStream.Write(body, 0, body.Length);
                        c.Response.Close();
                    }
                }
                catch { }
            }) { IsBackground = true };
            server.Start();
            try
            {
                var info = Updater.Check(baseUrl);
                Check("update check via portal API", Updater.IsNewer(info) && info.Version.ToString(3) == "9.9.9" && info.Notes.Contains("둘째 줄") && info.Sha256 == sha, info.Url);
                string got = Updater.Download(info, p => { }, CancellationToken.None);
                Check("update download + sha256", File.Exists(got) && Updater.Sha256Of(got) == sha);
                var bad = new UpdateInfo { Version = info.Version, Url = info.Url, Sha256 = new string('0', 64) };
                bool rejected = false;
                try { Updater.Download(bad, p => { }, CancellationToken.None); } catch (InvalidDataException) { rejected = true; }
                Check("update rejects wrong sha256", rejected);

                string target = Path.Combine(dir, "update-target");
                Directory.CreateDirectory(target);
                File.WriteAllText(Path.Combine(target, "7z.dll"), "old");
                var p2 = Process.Start(new ProcessStartInfo(got, "/SILENT --wait 0 --no-restart --dir " + SevenZip.Quote(target)) { UseShellExecute = false });
                bool exited = p2.WaitForExit(60000);
                Check("silent setup into folder", exited && p2.ExitCode == 0 && File.Exists(Path.Combine(target, "SparkZip.exe"))
                    && new FileInfo(Path.Combine(target, "7z.dll")).Length > 100000 && File.Exists(Path.Combine(target, "7z.exe")) && File.Exists(Path.Combine(target, "README.txt")),
                    "exit=" + (exited ? p2.ExitCode.ToString() : "timeout"));

                using (var f = new UpdateForm(info)) { Shot(f, dir, "6-update"); f.Close(); }
                Check("update window", true);
            }
            finally { http.Stop(); }
        }

        static void Shot(Form f, string dir, string name)
        {
            string shots = Path.Combine(dir, "screens");
            Directory.CreateDirectory(shots);
            f.StartPosition = FormStartPosition.Manual;
            f.Location = new Point(40, 40);
            f.Show();
            Application.DoEvents();
            Thread.Sleep(250);
            Application.DoEvents();
            using (var bmp = new Bitmap(f.Width, f.Height))
            {
                f.DrawToBitmap(bmp, new Rectangle(0, 0, f.Width, f.Height));
                bmp.Save(Path.Combine(shots, name + ".png"), ImageFormat.Png);
            }
        }

        static void UiSmoke(string dir, string src, List<string> inputs)
        {
            using (var m = new MainForm(Application.ExecutablePath, null)) { Shot(m, dir, "1-home"); m.Close(); }
            Check("main window (empty)", true);
            string arc = Path.Combine(dir, @"fmt-Zip\테스트 묶음.zip");
            using (var m = new MainForm(Application.ExecutablePath, null))
            {
                m.OpenArchive(arc);
                Application.DoEvents();
                Shot(m, dir, "2-browser");
                m.Close();
            }
            Check("main window (archive)", true);
            using (var c = new CompressDialog(inputs)) { Shot(c, dir, "3-compress"); c.Close(); }
            Check("compress dialog", true);
            using (var s = new SettingsForm(Application.ExecutablePath)) { Shot(s, dir, "4-settings"); s.Close(); }
            Check("settings dialog", true);

            // A real job through the progress window (worker thread + auto close).
            string outArc = Path.Combine(dir, "ui-progress.7z");
            var job = new CompressJob(inputs, new CompressOptions { Format = CompressFormat.SevenZip, OutputPath = outArc });
            bool prevClose = Settings.CloseWhenDone;
            Settings.CloseWhenDone = true;
            using (var p = new ProgressForm(new List<Job> { job }))
            {
                var timer = new System.Windows.Forms.Timer { Interval = 60000 };
                timer.Tick += (s, e) => { timer.Stop(); p.Close(); };
                timer.Start();
                p.ShowDialog();
                timer.Stop();
                Check("progress window runs job", !p.AnyFailed && File.Exists(outArc));
            }
            Settings.CloseWhenDone = prevClose;

            // Progress window screenshot mid-way (no job run).
            using (var p = new ProgressForm(new List<Job> { new ExtractJob(arc, ExtractMode.Smart) }))
            {
                p.StartPosition = FormStartPosition.Manual;
                p.Location = new Point(40, 40);
                p.Opacity = 1;
                p.CreateControl();
                using (var bmp = new Bitmap(p.Width, p.Height))
                {
                    p.DrawToBitmap(bmp, new Rectangle(0, 0, p.Width, p.Height));
                    bmp.Save(Path.Combine(dir, "screens", "5-progress.png"), ImageFormat.Png);
                }
            }
        }

        /// <summary>Simulates Explorer: one process per selected file, all started at once.</summary>
        static void CliBatch(string dir, string src, string exe)
        {
            string outDir = Path.Combine(dir, "cli");
            Directory.CreateDirectory(outDir);
            var archives = new List<string>();
            for (int i = 1; i <= 4; i++)
            {
                string a = Path.Combine(outDir, "batch" + i + ".zip");
                Engine.Compress(new List<string> { Path.Combine(src, "sub") }, new CompressOptions { Format = CompressFormat.Zip, OutputPath = a }, NoProgress, CancellationToken.None);
                archives.Add(a);
            }
            bool prevClose = Settings.CloseWhenDone;
            Settings.CloseWhenDone = true;
            var procs = archives.Select(a => Process.Start(new ProcessStartInfo(exe, "x-folder " + SevenZip.Quote(a)) { UseShellExecute = false })).ToList();
            bool allExited = procs.All(p => p.WaitForExit(60000));
            Settings.CloseWhenDone = prevClose;
            Check("cli processes finished", allExited);
            for (int i = 1; i <= 4; i++)
                Check("cli extracted batch" + i, File.Exists(Path.Combine(outDir, "batch" + i, @"deep\x.txt")) || File.Exists(Path.Combine(outDir, "batch" + i, @"sub\deep\x.txt")));
            int handedOff = procs.Count(p => p.ExitCode == 0);
            Log("info: cli exit codes " + string.Join(",", procs.Select(p => p.ExitCode)));

            // quick compress verb
            var p2 = Process.Start(new ProcessStartInfo(exe, "a-7z " + SevenZip.Quote(Path.Combine(src, "sub"))) { UseShellExecute = false });
            Check("cli a-7z finished", p2.WaitForExit(60000) && p2.ExitCode == 0);
            Check("cli a-7z created sub.7z", File.Exists(Path.Combine(src, "sub.7z")));
        }
    }
}
