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
        public static readonly string[] Files = { "SparkZip.exe", "7z.exe", "7z.dll", "License-7zip.txt", "README.txt" };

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

        /// <summary>Copies the app next to this exe into <paramref name="dir"/> and registers it. Returns the installed exe.</summary>
        public static string Install(string dir, bool shortcut = true, bool uninstallEntry = true)
        {
            string from = Path.GetDirectoryName(Path.GetFullPath(System.Windows.Forms.Application.ExecutablePath));
            Directory.CreateDirectory(dir);
            foreach (var f in Files)
            {
                string s = Path.Combine(from, f);
                if (File.Exists(s)) File.Copy(s, Path.Combine(dir, f), true);
            }
            string exe = Path.Combine(dir, "SparkZip.exe");
            ShellIntegration.Register(exe);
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

        /// <summary>Removes menu, shortcut, uninstall entry and settings. Deletes the folder after this process exits.</summary>
        public static void Uninstall(bool deleteFolder)
        {
            ShellIntegration.Unregister();
            try { if (File.Exists(ShortcutPath)) File.Delete(ShortcutPath); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\SparkZip", false); } catch { }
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
