using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using Microsoft.Win32;

namespace SparkZip
{
    /// <summary>
    /// Per-user install (no admin): copies the app to %LOCALAPPDATA%\Programs\SparkZip, adds the
    /// right-click menu, a Start menu shortcut and an entry in "Apps &amp; features" for uninstalling.
    /// </summary>
    public static class Installer
    {
        const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\SparkZip";

        public static string DefaultDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "SparkZip"); }
        }

        public static string ShortcutPath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "SparkZip.lnk"); }
        }

        public static bool RunningFrom(string dir)
        {
            string here = Path.GetDirectoryName(Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath)).TrimEnd('\\');
            return string.Equals(here, Path.GetFullPath(dir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsInstalled
        {
            get { return File.Exists(Path.Combine(DefaultDir, "SparkZip.exe")); }
        }

        /// <summary>
        /// Copies this exe (as SparkZip.exe) plus the engine into <paramref name="dir"/> and registers it.
        /// Waits for <paramref name="waitPid"/> and retries while old files are still in use (updates).
        /// Returns the installed exe.
        /// </summary>
        public static string Install(string dir, bool shortcut = true, bool uninstallEntry = true, int waitPid = 0, bool register = true)
        {
            try { if (waitPid > 0) Process.GetProcessById(waitPid).WaitForExit(30000); } catch { }
            string self = Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath);
            string from = Path.GetDirectoryName(self);
            dir = Path.GetFullPath(dir);
            Directory.CreateDirectory(dir);
            bool sameDir = string.Equals(from.TrimEnd('\\'), dir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
            Exception last = null;
            for (int attempt = 0; attempt < 40; attempt++)
            {
                try
                {
                    string target = Path.Combine(dir, "SparkZip.exe");
                    if (!string.Equals(self, target, StringComparison.OrdinalIgnoreCase)) File.Copy(self, target, true);
                    foreach (var f in Embedded.Names)
                    {
                        string dst = Path.Combine(dir, f);
                        string src = Path.Combine(from, f);
                        if (!sameDir && File.Exists(src)) File.Copy(src, dst, true);
                        else if (!sameDir || !File.Exists(dst)) Embedded.Write(f, dst);
                    }
                    last = null;
                    break;
                }
                catch (Exception ex) { last = ex; System.Threading.Thread.Sleep(500); } // old version still closing
            }
            if (last != null) throw last;
            string exe = Path.Combine(dir, "SparkZip.exe");
            if (register) ShellIntegration.Register(exe);
            if (shortcut) CreateShortcut(ShortcutPath, exe);
            if (uninstallEntry)
            {
                using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey))
                {
                    string ver = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
                    k.SetValue("DisplayName", "SparkZip");
                    k.SetValue("DisplayVersion", ver);
                    k.SetValue("Publisher", "SparkZip");
                    k.SetValue("DisplayIcon", exe + ",0");
                    k.SetValue("InstallLocation", dir);
                    k.SetValue("UninstallString", "\"" + exe + "\" --uninstall");
                    k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    long size = 0;
                    foreach (var f in Directory.GetFiles(dir)) size += new FileInfo(f).Length;
                    k.SetValue("EstimatedSize", (int)(size / 1024), RegistryValueKind.DWord);
                }
            }
            return exe;
        }

        /// <summary>After an update: refresh the version shown in "Apps" if this copy is the installed one.</summary>
        public static void RefreshVersion(string exe)
        {
            using (var k = Registry.CurrentUser.OpenSubKey(UninstallKey, true))
            {
                if (k == null) return;
                var loc = k.GetValue("InstallLocation") as string;
                if (loc != null && string.Equals(Path.GetFullPath(loc).TrimEnd('\\'), Path.GetDirectoryName(Path.GetFullPath(exe)), StringComparison.OrdinalIgnoreCase))
                    k.SetValue("DisplayVersion", Assembly.GetExecutingAssembly().GetName().Version.ToString(3));
            }
        }

        /// <summary>Removes menu, shortcut, uninstall entry and settings. Deletes the folder after this process exits.</summary>
        public static void Uninstall(bool deleteFolder)
        {
            ShellIntegration.Unregister();
            try { if (File.Exists(ShortcutPath)) File.Delete(ShortcutPath); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\SparkZip", false); } catch { }
            try { if (Directory.Exists(OpLog.Root)) Directory.Delete(OpLog.Root, true); } catch { }
            if (deleteFolder)
            {
                string dir = Path.GetDirectoryName(Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath));
                // Only ever remove our own install folder.
                if (string.Equals(Path.GetFileName(dir), "SparkZip", StringComparison.OrdinalIgnoreCase) && File.Exists(Path.Combine(dir, "7z.dll")))
                {
                    Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rmdir /s /q \"" + dir + "\"")
                    {
                        CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = Path.GetTempPath(),
                    });
                }
            }
        }

        static void CreateShortcut(string lnk, string target)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(lnk));
                var t = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(t);
                object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                var st = sc.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { Path.GetDirectoryName(target) });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "SparkZip 압축 프로그램" });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            catch { }
        }
    }
}
