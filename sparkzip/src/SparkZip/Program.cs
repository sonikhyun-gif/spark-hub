using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace SparkZip
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string exe = Application.ExecutablePath;

            if (args.Any(a => a.Equals("/SILENT", StringComparison.OrdinalIgnoreCase) || a.Equals("/VERYSILENT", StringComparison.OrdinalIgnoreCase)
                || a.Equals("--install", StringComparison.OrdinalIgnoreCase)))
                return SilentInstall(args);

            if (args.Length > 0)
            {
                switch (args[0].ToLowerInvariant())
                {
                    case "--register": ShellIntegration.Register(exe); return 0;
                    case "--unregister": ShellIntegration.Unregister(); return 0;

                    case "--uninstall":
                        if (!args.Contains("--quiet") && MessageBox.Show("SparkZip을 제거할까요?\n우클릭 메뉴, 시작 메뉴 바로 가기, 설정이 모두 지워집니다.",
                                "SparkZip 제거", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
                        Installer.Uninstall(Installer.RunningFrom(Installer.DefaultDir));
                        if (!args.Contains("--quiet")) MessageBox.Show("SparkZip을 제거했습니다.", "SparkZip", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        return 0;
                    case "--selftest-report": return SelfTest.RunReportOnly(args[1]);
                    case "--selftest": return SelfTest.Run(args.Length > 1 ? args[1] : Path.Combine(Path.GetTempPath(), "SparkZip-selftest"), exe);
                }
            }

            // Unexpected errors become error reports (sent on a later start).
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) =>
            {
                Reporter.Crash(e.Exception, "ui");
                Ui.ErrorWithReport(null, "예상하지 못한 오류가 났습니다." + (Settings.SendErrorReports ? " 오류 기록을 남겼고, 다음에 SparkZip을 실행하면 자동으로 전달됩니다." : "")
                    + "\n무엇을 하다가 났는지 알려 주시면 고치는 데 도움이 됩니다.\n\n" + e.Exception.Message, "예상하지 못한 오류 창");
            };
            AppDomain.CurrentDomain.UnhandledException += (s, e) => { var ex = e.ExceptionObject as Exception; if (ex != null) Reporter.Crash(ex, "background"); };
            Reporter.SendPendingInBackground();

            if (!SevenZip.Available)
            {
                Ui.Error(null, "압축 엔진(7z.exe, 7z.dll)을 찾을 수 없습니다.\nSparkZip.exe와 같은 폴더에 있어야 합니다.\n\n" + SevenZip.ExePath);
                return 2;
            }
            try
            {
                // The registered copy was moved or deleted: point the menu at this one.
                string reg = ShellIntegration.RegisteredExe();
                if (reg != null && !File.Exists(reg)) ShellIntegration.Register(exe);
            }
            catch { }

            if (args.Length == 1 && args[0] == "--updated")
            {
                Application.Run(new MainForm(exe, null) { JustUpdated = true });
                return 0;
            }

            if (args.Length == 0)
            {
                if (FirstRun(exe)) return 0;
                Application.Run(new MainForm(exe, null));
                return 0;
            }

            string verb = args[0].ToLowerInvariant();
            var paths = args.Skip(1).Where(p => p.Length > 0).ToList();
            switch (verb)
            {
                case "open":
                    Application.Run(new MainForm(exe, paths.FirstOrDefault()));
                    return 0;
                case "x-smart":
                case "x-folder":
                case "x-to":
                case "a-dialog":
                case "a-zip":
                case "a-7z":
                    paths = Batch.Collect(verb, paths);
                    if (paths == null) return 0; // handed over to the first instance
                    return RunVerb(verb, paths, exe);
                default:
                    // "SparkZip.exe file.zip" or files dropped on the exe.
                    var all = args.Where(a => File.Exists(a) || Directory.Exists(a)).ToList();
                    if (all.Count == 1 && File.Exists(all[0]) && ArchiveNames.IsArchive(all[0]))
                        Application.Run(new MainForm(exe, all[0]));
                    else if (all.Count > 0)
                        return RunVerb("a-dialog", all, exe);
                    else
                        Application.Run(new MainForm(exe, null));
                    return 0;
            }
        }

        static string Opt(string[] args, string name)
        {
            int i = Array.FindIndex(args, a => a.Equals(name, StringComparison.OrdinalIgnoreCase));
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }

        /// <summary>
        /// "SparkZip-Setup.exe /SILENT [--wait pid] [--dir folder] [--no-restart]": install or update
        /// without questions (used by the in-app updater). Default folder: %LOCALAPPDATA%\Programs\SparkZip.
        /// </summary>
        static int SilentInstall(string[] args)
        {
            int pid; int.TryParse(Opt(args, "--wait"), out pid);
            string dir = Opt(args, "--dir") ?? Installer.DefaultDir;
            bool isDefault = string.Equals(Path.GetFullPath(dir).TrimEnd('\\'), Path.GetFullPath(Installer.DefaultDir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
            string target = Path.Combine(dir, "SparkZip.exe");
            string reg = ShellIntegration.RegisteredExe();
            bool register = isDefault || (reg != null && string.Equals(Path.GetFullPath(reg), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase));
            bool restart = !args.Any(a => a.Equals("--no-restart", StringComparison.OrdinalIgnoreCase));
            try
            {
                string installed = Installer.Install(dir, shortcut: isDefault, uninstallEntry: isDefault, waitPid: pid, register: register);
                Installer.RefreshVersion(installed);
                Settings.FirstRunDone = true;
                if (restart) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(installed, "--updated") { UseShellExecute = false, WorkingDirectory = dir });
            }
            catch (Exception ex)
            {
                if (restart) Ui.Error(null, "SparkZip을 설치(업데이트)하지 못했습니다.\n열린 SparkZip 창을 모두 닫고 다시 시도하세요.\n\n" + ex.Message);
                return 3;
            }
            Updater.CleanupLater(Application.ExecutablePath);
            return 0;
        }

        /// <summary>First start: offer to install (per user, no admin). Returns true when the installed copy took over.</summary>
        static bool FirstRun(string exe)
        {
            if (Installer.RunningFrom(Installer.DefaultDir)) return false;
            bool isSetup = Path.GetFileName(exe).StartsWith("SparkZip-Setup", StringComparison.OrdinalIgnoreCase);
            if (Settings.FirstRunDone && !isSetup) return false;
            Settings.FirstRunDone = true;
            var a = MessageBox.Show(
                (Installer.IsInstalled ? "SparkZip " + Updater.CurrentText + "(으)로 업데이트할까요?\n\n" : "SparkZip " + Updater.CurrentText + "을 이 PC에 설치할까요? (관리자 권한 필요 없음)\n\n") +
                "· 탐색기 우클릭 메뉴: 'SparkZip 압축하기' / 'SparkZip 압축 풀기'\n" +
                "· 시작 메뉴에 SparkZip 추가\n" +
                "· 설정 > 앱에서 언제든 제거 가능\n\n" +
                "[예] 설치 (권장)     [아니요] 설치하지 않고 이 위치에서 실행",
                "SparkZip", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (a == DialogResult.Yes)
            {
                try
                {
                    string installed = Installer.Install(Installer.DefaultDir);
                    MessageBox.Show("설치했습니다.\n이제 탐색기에서 파일을 마우스 오른쪽 버튼으로 눌러 보세요." +
                        (ShellIntegration.IsWindows11 ? "\n\n(Windows 11은 '더 많은 옵션 표시' 안에 있습니다. [설정]에서 바로 보이게 바꿀 수 있어요.)" : ""),
                        "SparkZip", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    System.Diagnostics.Process.Start(installed);
                    return true;
                }
                catch (Exception ex) { Ui.Error(null, "설치하지 못했습니다.\n" + ex.Message); }
            }
            else if (!ShellIntegration.IsRegistered()
                && MessageBox.Show("탐색기 우클릭 메뉴에 SparkZip을 추가할까요?\n(이 위치의 SparkZip.exe를 사용합니다)", "SparkZip",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes)
            {
                try { ShellIntegration.Register(exe); }
                catch (Exception ex) { Ui.Error(null, "메뉴를 등록하지 못했습니다.\n" + ex.Message); }
            }
            return false;
        }

        /// <summary>When several volumes of one split archive are selected, keep only the first one.</summary>
        internal static List<string> FirstVolumes(List<string> paths)
        {
            var set = new HashSet<string>(paths, StringComparer.OrdinalIgnoreCase);
            var keep = new List<string>();
            foreach (var p in paths)
            {
                string name = Path.GetFileName(p);
                var m = Regex.Match(name, @"^(.*)\.part0*(\d+)\.rar$", RegexOptions.IgnoreCase);
                if (m.Success && int.Parse(m.Groups[2].Value) > 1) continue;
                m = Regex.Match(name, @"^(.*)\.(\d{3})$");
                if (m.Success && int.Parse(m.Groups[2].Value) > 1) continue;
                m = Regex.Match(name, @"^(.*)\.(r\d{2}|z\d{2})$", RegexOptions.IgnoreCase);
                if (m.Success)
                {
                    string dir = Path.GetDirectoryName(p);
                    string b = m.Groups[1].Value;
                    if (set.Contains(Path.Combine(dir, b + ".rar")) || set.Contains(Path.Combine(dir, b + ".zip"))) continue;
                }
                keep.Add(p);
            }
            return keep;
        }

        static int RunVerb(string verb, List<string> paths, string exe)
        {
            paths = paths.Where(p => File.Exists(p) || Directory.Exists(p)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (paths.Count == 0) return 1;
            var jobs = new List<Job>();
            switch (verb)
            {
                case "x-smart":
                case "x-folder":
                    foreach (var a in FirstVolumes(paths.Where(File.Exists).ToList()))
                        jobs.Add(new ExtractJob(a, verb == "x-smart" ? ExtractMode.Smart : ExtractMode.OwnFolder));
                    break;
                case "x-to":
                {
                    var archives = FirstVolumes(paths.Where(File.Exists).ToList());
                    if (archives.Count == 0) return 1;
                    string dest = Ui.PickFolder(null, archives.Count == 1
                        ? Path.GetFileName(archives[0]) + " 압축을 풀 위치를 고르세요"
                        : "압축 파일 " + archives.Count + "개를 풀 위치를 고르세요", Path.GetDirectoryName(archives[0]));
                    if (dest == null) return 0;
                    foreach (var a in archives)
                    {
                        // Several archives into one place: each gets its own folder, so contents never mix.
                        if (archives.Count > 1) jobs.Add(new ExtractJob(a, ExtractMode.Smart, dest));
                        else jobs.Add(new ExtractJob(a, ExtractMode.Into, dest) { Overwrite = Settings.Overwrite });
                    }
                    break;
                }
                case "a-dialog":
                    using (var dlg = new CompressDialog(paths))
                    {
                        if (dlg.ShowDialog() != DialogResult.OK) return 0;
                        jobs.Add(new CompressJob(paths, dlg.Result));
                    }
                    break;
                case "a-zip":
                case "a-7z":
                {
                    var fmt = verb == "a-zip" ? CompressFormat.Zip : CompressFormat.SevenZip;
                    var o = new CompressOptions
                    {
                        Format = fmt,
                        Level = Settings.DefaultLevel,
                        OutputPath = ArchiveNames.UniqueFile(ArchiveNames.DefaultArchivePath(paths, fmt)),
                    };
                    jobs.Add(new CompressJob(paths, o));
                    break;
                }
            }
            if (jobs.Count == 0) return 1;
            var form = new ProgressForm(jobs);
            Application.Run(form);
            return form.AnyFailed ? 1 : 0;
        }
    }

    /// <summary>
    /// Explorer starts one process per selected file. The first process for a verb collects the
    /// paths from the others over a named pipe, so a multi-selection becomes one job list.
    /// </summary>
    static class Batch
    {
        const int IdleMs = 600;

        static string Name(string verb)
        {
            string user = Regex.Replace(Environment.UserName ?? "u", @"[^\w]", "_");
            return "SparkZip_" + verb + "_" + user + "_" + System.Diagnostics.Process.GetCurrentProcess().SessionId;
        }

        public static List<string> Collect(string verb, List<string> mine)
        {
            string name = Name(verb);
            var mutex = new Mutex(false, @"Local\" + name);
            bool owner = false;
            for (int attempt = 0; attempt < 4 && !owner; attempt++)
            {
                try { owner = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { owner = true; }
                if (owner) break;
                if (Send(name, mine)) { mutex.Dispose(); return null; }
                Thread.Sleep(100);
            }
            if (!owner) { mutex.Dispose(); return mine; } // could not reach the first instance: work alone

            var all = new List<string>(mine);
            var started = DateTime.UtcNow;
            try
            {
                while ((DateTime.UtcNow - started).TotalSeconds < 10)
                {
                    using (var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
                    {
                        var ar = server.BeginWaitForConnection(null, null);
                        if (!ar.AsyncWaitHandle.WaitOne(IdleMs)) break;
                        server.EndWaitForConnection(ar);
                        try
                        {
                            var len = new byte[4];
                            if (ReadAll(server, len) && BitConverter.ToInt32(len, 0) is int n && n > 0 && n < 1 << 24)
                            {
                                var buf = new byte[n];
                                if (ReadAll(server, buf))
                                {
                                    all.AddRange(Encoding.UTF8.GetString(buf).Split('\n').Where(s => s.Length > 0));
                                    server.WriteByte(1);
                                    server.Flush();
                                    server.WaitForPipeDrain();
                                }
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }
            finally
            {
                try { mutex.ReleaseMutex(); } catch { }
                mutex.Dispose();
            }
            return all;
        }

        static bool ReadAll(Stream s, byte[] buf)
        {
            int off = 0;
            while (off < buf.Length)
            {
                int n = s.Read(buf, off, buf.Length - off);
                if (n <= 0) return false;
                off += n;
            }
            return true;
        }

        static bool Send(string name, List<string> paths)
        {
            {
                try
                {
                    using (var c = new NamedPipeClientStream(".", name, PipeDirection.InOut))
                    {
                        c.Connect(1500);
                        var data = Encoding.UTF8.GetBytes(string.Join("\n", paths));
                        c.Write(BitConverter.GetBytes(data.Length), 0, 4);
                        c.Write(data, 0, data.Length);
                        c.Flush();
                        if (c.ReadByte() == 1) return true;
                    }
                }
                catch { }
            }
            return false;
        }
    }
}
