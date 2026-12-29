using System;
using Microsoft.Win32;

namespace SparkZip
{
    /// <summary>User settings, kept in HKCU\Software\SparkZip.</summary>
    public static class Settings
    {
        const string KeyPath = @"Software\SparkZip";

        static object Get(string name, object def)
        {
            try
            {
                using (var k = Registry.CurrentUser.OpenSubKey(KeyPath))
                    return k == null ? def : (k.GetValue(name) ?? def);
            }
            catch { return def; }
        }

        static void Set(string name, object value)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(KeyPath))
                k.SetValue(name, value, value is int ? RegistryValueKind.DWord : RegistryValueKind.String);
        }

        static bool GetBool(string n, bool d) { return Convert.ToInt32(Get(n, d ? 1 : 0)) != 0; }
        static void SetBool(string n, bool v) { Set(n, v ? 1 : 0); }

        public static bool OpenFolderAfterExtract { get { return GetBool("OpenFolderAfterExtract", false); } set { SetBool("OpenFolderAfterExtract", value); } }
        public static bool OpenFolderAfterCompress { get { return GetBool("OpenFolderAfterCompress", false); } set { SetBool("OpenFolderAfterCompress", value); } }
        public static bool CloseWhenDone { get { return GetBool("CloseWhenDone", true); } set { SetBool("CloseWhenDone", value); } }
        public static bool FirstRunDone { get { return GetBool("FirstRunDone", false); } set { SetBool("FirstRunDone", value); } }

        public static bool SendErrorReports { get { return GetBool("SendErrorReports", true); } set { SetBool("SendErrorReports", value); } }

        /// <summary>On/off settings in words, for a report the user writes.</summary>
        public static string StateText
        {
            get
            {
                Func<bool, string> on = b => b ? "켜짐" : "꺼짐";
                string menu; try { menu = on(ShellIntegration.IsRegistered()); } catch { menu = "모름"; }
                return "우클릭 메뉴 " + menu + ", 새 버전 확인 " + on(AutoCheckUpdates) + ", 오류 자동 보내기 " + on(SendErrorReports)
                    + ", 같은 이름 " + Overwrite + ", 기본 형식 " + DefaultFormat + " 레벨 " + DefaultLevel;
            }
        }

        public static bool AutoCheckUpdates { get { return GetBool("AutoCheckUpdates", true); } set { SetBool("AutoCheckUpdates", value); } }
        /// <summary>"version|date" of the last new-version window, so each version asks once a day at most.</summary>
        public static string LastUpdateNotice { get { return Get("LastUpdateNotice", "") as string ?? ""; } set { Set("LastUpdateNotice", value ?? ""); } }

        public static OverwriteMode Overwrite
        {
            get { int v = Convert.ToInt32(Get("Overwrite", 0)); return v >= 0 && v <= 2 ? (OverwriteMode)v : OverwriteMode.Rename; }
            set { Set("Overwrite", (int)value); }
        }

        public static CompressFormat DefaultFormat
        {
            get { int v = Convert.ToInt32(Get("DefaultFormat", 0)); return Enum.IsDefined(typeof(CompressFormat), v) ? (CompressFormat)v : CompressFormat.Zip; }
            set { Set("DefaultFormat", (int)value); }
        }

        public static int DefaultLevel
        {
            get { int v = Convert.ToInt32(Get("DefaultLevel", 5)); return v < 0 || v > 9 ? 5 : v; }
            set { Set("DefaultLevel", value); }
        }
    }
}
