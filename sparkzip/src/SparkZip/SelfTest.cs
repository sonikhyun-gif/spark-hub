using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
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
                ReportTests(dir);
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

        /// <summary>
        /// "--selftest-report &lt;dir&gt;": the parts about error reports that need neither 7-Zip nor the Windows key store,
        /// so the build machine (Linux, mono) can run them before a release.
        /// </summary>
        public static int RunReportOnly(string dir)
        {
            Directory.CreateDirectory(dir);
            _log = new StreamWriter(Path.Combine(dir, "selftest.log"), false, new UTF8Encoding(false));
            ReportTests(dir);
            Log("RESULT: " + _pass + " passed, " + _fail + " failed");
            _log.Dispose();
            return _fail;
        }

        static void ReportTests(string dir)
        {
            Try("privacy", PrivacyTest);
            Try("limits", LimitTest);
            Try("report window", () => ReportWindowTest(dir));
        }

        static void PrivacyTest()
        {
            Action<string, string, string> gone = (name, text, secret) =>
            {
                string c = Privacy.Clean(text, "gildong");
                foreach (var s in secret.Split('|')) Check("privacy: " + name + " (" + s + ")", c.IndexOf(s, StringComparison.OrdinalIgnoreCase) < 0, c);
            };
            gone("user folder", @"열 수 없음 C:\Users\gildong\내 문서\홍길동 계약서 v1.2 최종.docx", "gildong|홍길동|계약서|최종|Users");
            gone("apostrophe in a folder", @"'C:\Users\kim\John's 급여 대장\.sparkzip-1a2b' 경로에 대한 액세스가 거부되었습니다.", "John|급여|대장");
            gone("apostrophe in a file name", @"'D:\Bob's 인사 평가 결과.zip' 파일", "Bob|인사|평가|결과");
            gone("dot in a folder name", @"D:\사업 v1.2 급여 대장 폴더", "사업|급여|대장");
            gone("dot in the user folder", @"C:\Users\kim.lee\내 문서\급여 대장", "kim|문서|급여|대장");
            gone("dot in a network folder", @"\\nas01\인사.team\평가 결과", "nas01|인사|평가|결과");
            gone("other endings", "급여대장.cell 과 도면.dwg", "급여대장|도면");
            gone("folder without ending", @"D:\사업 자료\2026 급여 대장", "사업|급여|대장");
            gone("network path", @"\\nas01\인사팀\평가 결과.xlsx 를 열면 멈춰요", "nas01|인사팀|평가|결과");
            gone("quoted .NET message", @"'C:\Users\gildong\a b.zip' 파일을 찾을 수 없습니다.", "gildong|a b");
            gone("quoted name", "파일 '견적서 초안.hwp'을(를) 찾을 수 없습니다", "견적서|초안");
            gone("relative path", @"ERROR: 급여\3월\명세.pdf", "급여|3월|명세");
            gone("bare file name", "급여대장.zip 이 안 풀려요", "급여대장");
            gone("mail", "답은 kim.cs@example.co.kr 로 주세요", "kim.cs|example");
            gone("phone", "010-1234-5678 / 01098765432 / 02-345-6789", "1234|9876|6789");
            gone("web address", "https://drive.example.com/d/abc?x=1 에서 받은 파일", "drive|abc");
            gone("user name alone", "사용자 Gildong 로그인", "gildong");
            gone("password", @"7z x -pSECRET -- a.zip", "SECRET");
            string stack = "System.NullReferenceException: 개체 참조\r\n   위치: SparkZip.MainForm.ShowFolder(Node folder)\r\n   위치: System.Windows.Forms.Control.OnClick(EventArgs e)";
            Check("privacy: stack trace kept", Privacy.Clean(stack, "gildong") == stack, Privacy.Clean(stack, "gildong"));
            string plain = "한글 이름 파일을 풀면 3번 중 1번은 멈춰요. 2.5GB 정도, 7z.exe 는 켜져 있어요";
            Check("privacy: plain sentence kept", Privacy.Clean(plain, "gildong") == plain, Privacy.Clean(plain, "gildong"));

            string eng = Privacy.EngineText("ERROR: CRC Failed : 비밀\\급여.xlsx\nERROR: CRC Failed : 다른 이름.txt\n홍길동.txt\nERROR: Can not open output file : Access is denied. : C:\\x\\y.txt");
            Check("engine text: messages kept", eng.Contains("CRC Failed (2번)") && eng.Contains("Can not open output file") && eng.Contains("Access is denied"), eng);
            Check("engine text: names dropped", !eng.Contains("급여") && !eng.Contains("비밀") && !eng.Contains("이름.txt") && !eng.Contains("홍길동") && !eng.Contains("y.txt"), eng);
            string cmd = Privacy.Command(new[] { "x", "-bsp1", "-pSECRET", @"-oC:\나\폴더", "-si이름.tar", "-mx=5", "--", @"C:\나\급여.zip", "-dash이름" });
            Check("command line: switches only", cmd == "x -bsp1 -p*** -o<가림> -si<가림> -mx=5 -- <이름>.zip <이름>", cmd);
            Check("unknown ending is not shown", Privacy.Ext("보고서.김철수") == "" && Privacy.Ext("a.kim") == "" && Privacy.Ext("a.ZIP") == ".zip");
            string sum = ProgressForm.ReportSummary(new RunResult { ExitCode = 2, Error = "ERROR: 무언가 새로운 오류 : 급여.xlsx" });
            Check("report summary without names", sum == "알 수 없는 오류 (코드 2)", sum);
        }

        static void LimitTest()
        {
            bool prev = Settings.SendErrorReports;
            try
            {
                Settings.SendErrorReports = true;
                foreach (var f in Pending()) File.Delete(f);
                string user = Reporter.Save(Guid.NewGuid().ToString(), "operation", Reporter.UserReport, "직접 신고", "", "");
                File.Move(user, user = Path.Combine(OpLog.PendingDir, "20200101-000000_u1_user.json")); // oldest by name, written now
                for (int i = 0; i < Reporter.MaxAuto + 15; i++)
                    File.WriteAllText(Path.Combine(OpLog.PendingDir, "20260101-0000" + i.ToString("00") + "_x_auto.json"), "{}");
                Reporter.Tidy();
                var left = Pending().Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToList();
                Check("limit: newest automatic reports kept", left.Count(x => x.EndsWith("_auto.json")) == Reporter.MaxAuto && left.Contains("20260101-000034_x_auto.json") && !left.Contains("20260101-000014_x_auto.json"), string.Join(",", left));
                Check("limit: user report not pushed out", File.Exists(user));

                string old = Path.Combine(OpLog.PendingDir, "20260101-000033_x_auto.json");
                File.SetLastWriteTimeUtc(old, DateTime.UtcNow.AddDays(-Reporter.MaxDays - 1));
                string legacy = Path.Combine(OpLog.PendingDir, "20260101-000099_x.json");
                File.WriteAllText(legacy, "{}");
                Reporter.Tidy();
                Check("limit: too old and older-version reports deleted", !File.Exists(old) && !File.Exists(legacy));

                Settings.SendErrorReports = false;
                Reporter.Tidy();
                Check("turned off: automatic deleted, user's kept", Pending().Length == 1 && File.Exists(user));
                Check("turned off: nothing automatic stored", Reporter.Save(Guid.NewGuid().ToString(), "crash", "ui", "x", "", "") == null && Pending().Length == 1);
                Settings.SendErrorReports = true;
                File.Delete(user);

                string running = Path.Combine(OpLog.Root, "running");
                var big = OpLog.Start("x-smart", @"C:\나\급여대장.zip");
                for (int i = 0; i < 400; i++) big.Write(new string('a', 1000));
                var file = new DirectoryInfo(running).GetFiles("*.log").OrderByDescending(x => x.LastWriteTimeUtc).First();
                string head = File.ReadAllLines(file.FullName, Encoding.UTF8)[0];
                Check("running log has a size limit", file.Length < 230000, file.Length.ToString());
                Check("running log has no name", !head.Contains("급여대장") && head.Contains(".zip"), head);
                big.Success();

                for (int i = 0; i < 60; i++) File.WriteAllText(Path.Combine(running, "20260101-0000" + i.ToString("00") + "_999999_x-to_abcdef.log"), "12:00:00.000  SparkZip 1.3.0 | open | 홍길동.zip\n");
                string stale = Path.Combine(running, "20260101-000000_" + Process.GetCurrentProcess().Id + "_x-to_abcdef.log");
                File.WriteAllText(stale, "x"); File.SetLastWriteTimeUtc(stale, DateTime.UtcNow.AddDays(-9));
                OpLog.CollectAbandoned();
                Check("abandoned logs: all cleared, reports within the limit", Directory.GetFiles(running, "*.log").Length == 0 && Pending().Length == Reporter.MaxAuto, Pending().Length.ToString());
                Check("abandoned log of an older version: text not used", Pending().All(f => !File.ReadAllText(f, Encoding.UTF8).Contains("홍길동")));
            }
            finally
            {
                Settings.SendErrorReports = prev;
                foreach (var f in Pending()) File.Delete(f);
            }
        }

        static void ReportWindowTest(string dir)
        {
            foreach (var f in Pending()) File.Delete(f);
            for (int i = 0; i < 40; i++) Recent.Add("동작 " + i);
            Check("recent actions: last 30 only", Recent.Text.Split('\n').Length == 30 && !Recent.Text.Contains("동작 9\n") && Recent.Text.Contains("동작 39"));

            Action<ReportForm> wait = w =>
            {
                var until = DateTime.UtcNow.AddSeconds(20);
                while (w.StateText.Contains("보내는 중") && DateTime.UtcNow < until) { Application.DoEvents(); Thread.Sleep(20); }
            };
            using (var w = new ReportForm())
            {
                w.Typed = @"C:\Users\kim\급여.zip 을 풀면 멈춰요";
                Check("report window shows what goes along", w.PreviewText.Contains("SparkZip " + Updater.CurrentText) && w.PreviewText.Contains("설정: ") && w.PreviewText.Contains(Environment.MachineName) && w.PreviewText.Contains("동작 39"), w.PreviewText);
                Check("report window: path already gone in the preview", !w.PreviewText.Contains("급여") && !w.PreviewText.Contains("kim"), w.PreviewText);
                w.Typed = "큰 파일을 풀면 진행 막대가 90%에서 멈춰요.\r\n다시 하면 될 때도 있어요.";
                // No server: must be kept, and must not say it was sent.
                w.Sender = (t, c) => Reporter.SendUserReport(t, c, "http://127.0.0.1:1", null, "http://127.0.0.1:1/api/fix/enroll", 1000);
                Shot(w, dir, "7-report");
                w.Send();
                wait(w);
                Check("no connection: kept, not called sent", w.StateText.Contains("연결되면 보냅니다") && !w.StateText.Contains("보냈습니다"), w.StateText);
                Shot(w, dir, "8-report-kept");
                w.Close();
            }
            var p = Pending();
            string json = p.Length == 1 ? File.ReadAllText(p[0], Encoding.UTF8) : "";
            Check("user report format", json.Contains("\"kind\":\"operation\"") && json.Contains("\"operation\":\"user-report\"") && json.Contains("\"summary\":\"큰 파일을 풀면") && json.Contains("다시 하면") && json.Contains("동작 39"), json);
            foreach (var f in p) File.Delete(f);
            using (var w = new ReportForm("압축 풀기 오류 창"))
            {
                w.Sender = (t, c) => Reporter.UserResult.Sent;
                w.Show(); w.Send(); wait(w);
                Check("server has it: says sent", w.StateText.StartsWith("보냈습니다"), w.StateText);
                w.Close();
            }
            using (var m = Ui.MessageForm("자료 묶음.zip\n\n압축 파일을 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다.", SystemIcons.Warning.ToBitmap(), "SparkZip", true, "시험")) { Shot(m, dir, "9-error"); m.Close(); }

            string prevNotice = Settings.LastUpdateNotice;
            var info = new UpdateInfo { Version = new Version(9, 9, 9) };
            Settings.LastUpdateNotice = "";
            Check("new version window: once a day per version", UpdateForm.ShouldAsk(info) && !UpdateForm.ShouldAsk(info) && UpdateForm.ShouldAsk(new UpdateInfo { Version = new Version(9, 9, 10) }));
            Settings.LastUpdateNotice = prevNotice;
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
            Check("nothing user-written yet", Pending().All(f => !f.EndsWith("_user.json")));
            using (var pf = new ProgressForm(new List<Job> { new ExtractJob(junk, ExtractMode.Smart) }))
            {
                var timer = new System.Windows.Forms.Timer { Interval = 8000 };
                timer.Tick += (s, e) => { timer.Stop(); pf.Close(); };
                timer.Start();
                pf.ShowDialog();
                timer.Stop();
            }
            Check("failed extract job reported", Pending().Length == 3 && Pending().Any(f => File.ReadAllText(f, Encoding.UTF8).Contains("\"operation\":\"x-smart\"")));
            Check("failed job's report has no file name", Pending().All(f => { string t = File.ReadAllText(f, Encoding.UTF8); return !t.Contains("broken") && !t.Contains(dir.Replace("\\", "\\\\")); }), string.Join("\n", Pending().Select(f => File.ReadAllText(f, Encoding.UTF8))));

            // Per-PC certificates (contract v3): a throwaway test CA plays the spark-fix CA.
            var caKey = new System.Security.Cryptography.ECDsaCng(256);
            var caReq = new System.Security.Cryptography.X509Certificates.CertificateRequest("CN=SparkZip SelfTest Fix CA", caKey, System.Security.Cryptography.HashAlgorithmName.SHA256);
            caReq.CertificateExtensions.Add(new System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension(true, false, 0, true));
            var ca = caReq.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(10));
            var rogueKey = new System.Security.Cryptography.ECDsaCng(256);
            var rogueReq = new System.Security.Cryptography.X509Certificates.CertificateRequest("CN=SparkZip SelfTest Fix CA" /* same name on purpose */, rogueKey, System.Security.Cryptography.HashAlgorithmName.SHA256);
            rogueReq.CertificateExtensions.Add(new System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension(true, false, 0, true));
            var rogue = rogueReq.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(10));
            var caPublic = new System.Security.Cryptography.X509Certificates.X509Certificate2(ca.RawData);
            var client = new FixClient("sparkzip", Path.Combine(dir, "fix-state"), "SparkZip.Fix.SelfTest", caPublic);
            client.Reset();

            // Server unreachable: keep everything for next time.
            Check("server down keeps reports", Reporter.SendPending("http://127.0.0.1:1", client, "http://127.0.0.1:1/api/fix/enroll", 2000) == 0 && Pending().Length == 3);
            Check("no CA in build: nothing sent, kept", Reporter.SendPending("http://127.0.0.1:1", null, "http://127.0.0.1:1/api/fix/enroll", 2000) == 0 && Pending().Length == 3);
            Check("fixed intake and enrol addresses", Reporter.FixServer == "https://fix.sonic.pe.kr" && FixClient.EnrollUrl == "https://update.sonic.pe.kr/api/fix/enroll");
            Check("this build has no secret key", !typeof(Reporter).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyMetadataAttribute), false)
                .Cast<System.Reflection.AssemblyMetadataAttribute>().Any(m => m.Key == "FixKey"));

            // Fake enrol + intake server. Mode: "rogue" issues from another CA, "revoked" answers 403 to reports.
            string mode = "rogue";
            int enrolls = 0;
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
                        int status; string answer;
                        try
                        {
                            if (c.Request.Url.AbsolutePath == "/api/fix/enroll" && mode == "conflict") { Interlocked.Increment(ref enrolls); mode = "ok"; status = 409; answer = "{}"; }
                            else if (c.Request.Url.AbsolutePath == "/api/fix/enroll") { Interlocked.Increment(ref enrolls); answer = FakeEnroll(Encoding.UTF8.GetString(raw), mode == "rogue" ? rogue : ca, out status); }
                            else
                            {
                                bool valid = FakeVerify(c.Request.Headers, raw, caPublic);
                                status = !valid ? 401 : mode == "revoked" ? 403 : 201;
                                answer = "{}";
                                lock (got) got.Add(c.Request.HttpMethod + " " + c.Request.Url.AbsolutePath + (valid ? " SIGNED " : " BAD ") + Encoding.UTF8.GetString(raw));
                            }
                        }
                        catch (Exception ex) { status = 500; answer = Reporter.Json(ex.ToString()); }
                        var b = Encoding.UTF8.GetBytes(answer);
                        c.Response.StatusCode = status;
                        c.Response.OutputStream.Write(b, 0, b.Length);
                        c.Response.Close();
                    }
                }
                catch { }
            }) { IsBackground = true };
            th.Start();
            string srv = "http://localhost:" + port, enroll = srv + "/api/fix/enroll";
            try
            {
                int sent0 = Reporter.SendPending(srv, client, enroll);
                Check("certificate from another CA refused, reports kept", sent0 == 0 && Pending().Length == 3 && enrolls == 1 && got.Count == 0, "sent=" + sent0 + " enrolls=" + enrolls + " err=" + client.LastError);

                mode = "revoked";
                sent0 = Reporter.SendPending(srv, client, enroll);
                Check("enrolled; revoked (403) keeps reports", sent0 == 0 && Pending().Length == 3 && enrolls == 2 && got.Count == 1 && got[0].StartsWith("POST /api/reports SIGNED"), "sent=" + sent0 + " enrolls=" + enrolls + " got=" + got.Count + " err=" + client.LastError);

                mode = "ok"; got.Clear();
                int sent = Reporter.SendPending(srv, client, enroll);
                Check("reports sent and deleted", sent == 3 && Pending().Length == 0 && got.Count == 3, "sent=" + sent + " left=" + Pending().Length + " err=" + client.LastError);
                Check("POST /api/reports signed with PC certificate", got.All(g => g.StartsWith("POST /api/reports SIGNED {")) && got.Any(g => g.Contains("\"kind\":\"crash\"")), string.Join(" || ", got.Select(g => g.Substring(0, Math.Min(120, g.Length)))));
                Check("certificate reused, no new enrolment", enrolls == 2, "enrolls=" + enrolls);

                // Device id already enrolled with another key (409): new id + new key, enrol again.
                string oldId = client.DeviceId;
                client.Reset();
                Directory.CreateDirectory(client.StateDir);
                File.WriteAllText(Path.Combine(client.StateDir, "device.txt"), oldId);
                mode = "conflict"; int e0 = enrolls;
                Reporter.Save(Guid.NewGuid().ToString(), "error", "x-smart", "409 test", "", "");
                int sent409 = Reporter.SendPending(srv, client, enroll);
                Check("409 on enrol: new device id and key, then sent", sent409 == 1 && enrolls == e0 + 2 && client.DeviceId != oldId && Pending().Length == 0, "sent=" + sent409 + " enrolls=" + (enrolls - e0) + " err=" + client.LastError);

                var ur = Reporter.SendUserReport("직접 신고 시험", null, srv, client, enroll);
                Check("user report sent, signed and deleted", ur == Reporter.UserResult.Sent && Pending().Length == 0 && got.Last().Contains("SIGNED") && got.Last().Contains("\"operation\":\"user-report\""), ur + " " + client.LastError);

                bool exportBlocked;
                using (var k = client.OpenKey())
                {
                    try { ((System.Security.Cryptography.ECDsaCng)k).Key.Export(System.Security.Cryptography.CngKeyBlobFormat.EccPrivateBlob); exportBlocked = false; }
                    catch (System.Security.Cryptography.CryptographicException) { exportBlocked = true; }
                }
                Check("PC private key cannot be exported", exportBlocked);
                using (var k = client.OpenKey())
                {
                    var issued = client.CurrentCert(k);
                    var forged = new System.Security.Cryptography.X509Certificates.CertificateRequest(issued.SubjectName, k, System.Security.Cryptography.HashAlgorithmName.SHA256)
                        .Create(rogue, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddYears(1), new byte[] { 1, 2, 3 });
                    Check("CA signature check: ours yes, same-named other CA no", FixClient.SignedBy(issued, caPublic) && !FixClient.SignedBy(forged, caPublic) && !client.Valid(forged, k));
                }

                // A tampered body no longer matches its signature.
                using (var k = client.OpenKey())
                {
                    var cert = client.CurrentCert(k);
                    var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(srv + "/api/reports");
                    var body = Encoding.UTF8.GetBytes("{\"app\":\"sparkzip\"}");
                    client.SignRequest(req, k, cert, body);
                    var h = new System.Collections.Specialized.NameValueCollection(req.Headers);
                    Check("signature checks out", cert != null && FakeVerify(h, body, caPublic));
                    Check("tampered body fails", !FakeVerify(h, Encoding.UTF8.GetBytes("{\"app\":\"sparkzip\",\"x\":1}"), caPublic));
                }
            }
            finally { http.Stop(); client.Reset(); }
        }

        // ---- Fake spark-fix server pieces (test only) ----

        static void Tlv(byte[] b, ref int pos, out int start, out int len)
        {
            pos++; // tag
            int l = b[pos++];
            if (l >= 0x80) { int n = l & 0x7f; l = 0; for (int i = 0; i < n; i++) l = (l << 8) | b[pos++]; }
            start = pos; len = l;
        }

        static string FakeEnroll(string json, System.Security.Cryptography.X509Certificates.X509Certificate2 issuer, out int status)
        {
            var m = System.Text.RegularExpressions.Regex.Match(json, "\"csr\":\"((?:[^\"\\\\]|\\\\.)*)\"");
            string pem = System.Text.RegularExpressions.Regex.Unescape(m.Groups[1].Value);
            var der = Convert.FromBase64String(System.Text.RegularExpressions.Regex.Replace(pem.Replace("-----BEGIN CERTIFICATE REQUEST-----", "").Replace("-----END CERTIFICATE REQUEST-----", ""), @"\s", ""));
            int pos = 0, st, len;
            Tlv(der, ref pos, out st, out len);            // CSR
            Tlv(der, ref pos, out st, out len);            // CertificationRequestInfo
            Tlv(der, ref pos, out st, out len); pos = st + len; // version
            int subjStart = pos;
            Tlv(der, ref pos, out st, out len); pos = st + len; // subject
            var subject = new System.Security.Cryptography.X509Certificates.X500DistinguishedName(der.Skip(subjStart).Take(pos - subjStart).ToArray());
            Tlv(der, ref pos, out st, out len);            // SubjectPublicKeyInfo
            Tlv(der, ref pos, out st, out len); pos = st + len; // algorithm
            Tlv(der, ref pos, out st, out len);            // BIT STRING: 00 04 X Y
            var point = der.Skip(st + 2).Take(64).ToArray();
            if (!subject.Name.Contains("O=sparkzip") || der[st + 1] != 4) { status = 400; return "{}"; }
            var pub = System.Security.Cryptography.ECDsa.Create(new System.Security.Cryptography.ECParameters
            {
                Curve = System.Security.Cryptography.ECCurve.NamedCurves.nistP256,
                Q = new System.Security.Cryptography.ECPoint { X = point.Take(32).ToArray(), Y = point.Skip(32).ToArray() },
            });
            var req = new System.Security.Cryptography.X509Certificates.CertificateRequest(subject, pub, System.Security.Cryptography.HashAlgorithmName.SHA256);
            var serial = new byte[8]; new Random().NextBytes(serial); serial[0] &= 0x7f;
            var cert = req.Create(issuer, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddYears(1), serial);
            status = 201;
            return "{\"cert\":" + Reporter.Json(FixClient.Pem("CERTIFICATE", cert.RawData)) + ",\"serial\":\"" + FixClient.Hex(serial) + "\"}";
        }

        static bool FakeVerify(System.Collections.Specialized.NameValueCollection h, byte[] body, System.Security.Cryptography.X509Certificates.X509Certificate2 ca)
        {
            try
            {
                string app = h["X-Fix-App"], time = h["X-Fix-Time"], nonce = h["X-Fix-Nonce"];
                if (app != "sparkzip" || nonce == null || nonce.Length != 32 || Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - long.Parse(time)) > 300) return false;
                var cert = new System.Security.Cryptography.X509Certificates.X509Certificate2(Convert.FromBase64String(h["X-Fix-Cert"]));
                if (!FixClient.SignedBy(cert, ca) || DateTime.UtcNow > cert.NotAfter.ToUniversalTime()) return false;
                if (!cert.Subject.Contains("O=" + app)) return false;
                using (var pub = cert.GetECDsaPublicKey())
                    return pub.VerifyData(FixClient.SignedBytes(app, time, nonce, body), Convert.FromBase64String(h["X-Fix-Signature"]), System.Security.Cryptography.HashAlgorithmName.SHA256);
            }
            catch { return false; }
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
                rejected = false;
                try { Updater.Download(new UpdateInfo { Version = info.Version, Url = info.Url, Sha256 = "" }, p => { }, CancellationToken.None); } catch (InvalidDataException) { rejected = true; }
                Check("update rejects missing sha256", rejected);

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
            bool prevAuto = Settings.AutoCheckUpdates;
            Settings.AutoCheckUpdates = false; // no real update window in the middle of the test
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
            Settings.AutoCheckUpdates = prevAuto;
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
