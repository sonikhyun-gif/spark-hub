using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace SparkZip
{
    /// <summary>
    /// Explorer right-click menu and "Open with" registration. Everything goes under
    /// HKEY_CURRENT_USER\Software\Classes, so no administrator rights are needed.
    /// </summary>
    public static class ShellIntegration
    {
        const string Classes = @"Software\Classes\";
        // Both cascades live under the same key (*\shell) so Explorer lists them on adjacent lines,
        // extract first. Registry key names decide the order.
        const string ExtractVerb = "SparkZip.1Extract";
        const string CompressVerb = "SparkZip.2Compress";
        const string LegacyCompressVerb = "SparkZip.Compress"; // v1.0–1.1
        const string LegacyExtractVerb = "SparkZip.Extract";   // v1.0–1.1 (under SystemFileAssociations)
        const string ProgId = "SparkZip.Archive";
        const string Win11ClassicKey = @"Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}";

        [DllImport("shell32.dll")]
        static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, EntryPoint = "SHChangeNotify")]
        static extern void SHChangeNotifyPath(int wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);

        public static bool IsRegistered()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(Classes + @"*\shell\" + CompressVerb))
                return k != null;
        }

        /// <summary>The SparkZip.exe the menu currently points at, or null.</summary>
        public static string RegisteredExe()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(Classes + @"*\shell\" + CompressVerb + @"\shell\1dialog\command"))
            {
                var v = k == null ? null : k.GetValue("") as string;
                if (string.IsNullOrEmpty(v) || v[0] != '"') return null;
                int end = v.IndexOf('"', 1);
                return end > 1 ? v.Substring(1, end - 1) : null;
            }
        }

        static void Verb(RegistryKey parent, string name, string label, string exe, string cmd, string icon = null)
        {
            using (var k = parent.CreateSubKey(name))
            {
                k.SetValue("MUIVerb", label);
                k.SetValue("MultiSelectModel", "Player");
                if (icon != null) k.SetValue("Icon", icon);
                using (var c = k.CreateSubKey("command"))
                    c.SetValue("", "\"" + exe + "\" " + cmd + " \"%1\"");
            }
        }

        static void Cascade(string keyPath, string label, string exe, Action<RegistryKey> items)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(keyPath))
            {
                k.SetValue("MUIVerb", label);
                k.SetValue("Icon", "\"" + exe + "\",0");
                k.SetValue("SubCommands", "");
                k.SetValue("MultiSelectModel", "Player");
                using (var shell = k.CreateSubKey("shell")) items(shell);
            }
        }

        public static void Register(string exe)
        {
            Unregister(false);
            string icon = "\"" + exe + "\",0";
            Action<RegistryKey> compressItems = s =>
            {
                Verb(s, "1dialog", "압축하기...", exe, "a-dialog");
                Verb(s, "2zip", "ZIP으로 바로 압축", exe, "a-zip");
                Verb(s, "37z", "7Z로 바로 압축", exe, "a-7z");
            };
            Cascade(Classes + @"*\shell\" + CompressVerb, "SparkZip 압축하기", exe, compressItems);
            Cascade(Classes + @"Directory\shell\" + CompressVerb, "SparkZip 압축하기", exe, compressItems);

            Action<RegistryKey> extractItems = s =>
            {
                Verb(s, "1smart", "여기에 풀기", exe, "x-smart");
                Verb(s, "2folder", "압축 파일 이름의 폴더에 풀기", exe, "x-folder");
                Verb(s, "3to", "다른 위치에 풀기...", exe, "x-to");
                Verb(s, "4open", "압축 파일 열기", exe, "open");
            };

            using (var pk = Registry.CurrentUser.CreateSubKey(Classes + ProgId))
            {
                pk.SetValue("", "SparkZip 압축 파일");
                using (var di = pk.CreateSubKey("DefaultIcon")) di.SetValue("", icon);
                using (var c = pk.CreateSubKey(@"shell\open\command")) c.SetValue("", "\"" + exe + "\" open \"%1\"");
            }
            using (var app = Registry.CurrentUser.CreateSubKey(Classes + @"Applications\SparkZip.exe"))
            {
                app.SetValue("FriendlyAppName", "SparkZip");
                using (var c = app.CreateSubKey(@"shell\open\command")) c.SetValue("", "\"" + exe + "\" open \"%1\"");
                using (var st = app.CreateSubKey("SupportedTypes"))
                    foreach (var ext in ArchiveNames.ExtractExtensions) st.SetValue("." + ext, "");
            }

            Cascade(Classes + @"*\shell\" + ExtractVerb, "SparkZip 압축 풀기", exe, extractItems);
            using (var k = Registry.CurrentUser.OpenSubKey(Classes + @"*\shell\" + ExtractVerb, true))
                k.SetValue("AppliesTo", AppliesToArchives());
            foreach (var ext in ArchiveNames.ExtractExtensions)
            {
                using (var ow = Registry.CurrentUser.CreateSubKey(Classes + "." + ext + @"\OpenWithProgids"))
                    ow.SetValue(ProgId, new byte[0], RegistryValueKind.None);
            }
            // The path stays the same across updates, so tell Explorer to drop its cached copy of the old icon.
            try { SHChangeNotifyPath(0x00002000 /* SHCNE_UPDATEITEM */, 0x0005 /* SHCNF_PATHW */, exe, IntPtr.Zero); } catch { }
            Notify();
        }

        public static void Unregister() { Unregister(true); }

        static void Unregister(bool notify)
        {
            var cu = Registry.CurrentUser;
            Del(cu, Classes + @"*\shell\" + CompressVerb);
            Del(cu, Classes + @"*\shell\" + ExtractVerb);
            Del(cu, Classes + @"Directory\shell\" + CompressVerb);
            Del(cu, Classes + @"*\shell\" + LegacyCompressVerb);
            Del(cu, Classes + @"Directory\shell\" + LegacyCompressVerb);
            Del(cu, Classes + ProgId);
            Del(cu, Classes + @"Applications\SparkZip.exe");
            foreach (var ext in ArchiveNames.ExtractExtensions)
            {
                Del(cu, Classes + @"SystemFileAssociations\." + ext + @"\shell\" + LegacyExtractVerb);
                try
                {
                    using (var ow = cu.OpenSubKey(Classes + "." + ext + @"\OpenWithProgids", true))
                        if (ow != null) ow.DeleteValue(ProgId, false);
                }
                catch { }
            }
            if (notify) Notify();
        }

        /// <summary>AQS condition that shows the extract menu only on archive files.</summary>
        public static string AppliesToArchives()
        {
            var parts = new System.Collections.Generic.List<string>();
            foreach (var ext in ArchiveNames.ExtractExtensions) parts.Add("System.FileExtension:=." + ext);
            return string.Join(" OR ", parts);
        }

        static void Del(RegistryKey root, string path)
        {
            try { root.DeleteSubKeyTree(path, false); } catch { }
        }

        static void Notify()
        {
            try { SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0, IntPtr.Zero, IntPtr.Zero); } catch { }
        }

        // ---- Windows 11: show the classic (full) right-click menu without "Show more options" ----

        public static bool IsWindows11 { get { return Environment.OSVersion.Version.Major >= 10 && Environment.OSVersion.Version.Build >= 22000; } }

        public static bool ClassicMenuEnabled
        {
            get
            {
                using (var k = Registry.CurrentUser.OpenSubKey(Win11ClassicKey + @"\InprocServer32")) return k != null;
            }
        }

        public static void SetClassicMenu(bool on)
        {
            if (on)
                using (var k = Registry.CurrentUser.CreateSubKey(Win11ClassicKey + @"\InprocServer32")) k.SetValue("", "");
            else
                Del(Registry.CurrentUser, Win11ClassicKey);
        }

        public static void RestartExplorer()
        {
            foreach (var p in Process.GetProcessesByName("explorer"))
                try { p.Kill(); p.WaitForExit(5000); } catch { }
            // Windows usually restarts the shell by itself; start it if it did not.
            System.Threading.Thread.Sleep(1500);
            if (Process.GetProcessesByName("explorer").Length == 0)
                Process.Start(new ProcessStartInfo("explorer.exe") { UseShellExecute = true });
        }
    }
}
