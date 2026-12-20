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

        /// <summary>Spark portal that hosts SparkZip updates (/api/apps/sparkzip/latest), reached over Tailscale.</summary>
        public const string DefaultPortalUrl = "http://100.100.251.31:1156";
        public static string PortalUrl
        {
            get { var v = Get("PortalUrl", "") as string; return string.IsNullOrWhiteSpace(v) ? DefaultPortalUrl : v.Trim().TrimEnd('/'); }
            set { Set("PortalUrl", value == null || value.Trim().TrimEnd('/') == DefaultPortalUrl ? "" : value.Trim().TrimEnd('/')); }
        }
        /// <summary>Error report server (sparkzip item on the DGX, reached over Tailscale).</summary>
        public const string DefaultReportUrl = "http://100.100.251.31:8156";
        public static string ReportUrl
        {
            get { var v = Get("ReportUrl", "") as string; return string.IsNullOrWhiteSpace(v) ? DefaultReportUrl : v.Trim().TrimEnd('/'); }
            set { Set("ReportUrl", value == null || value.Trim().TrimEnd('/') == DefaultReportUrl ? "" : value.Trim().TrimEnd('/')); }
        }
        public static bool SendErrorReports { get { return GetBool("SendErrorReports", true); } set { SetBool("SendErrorReports", value); } }

        public static bool AutoCheckUpdates { get { return GetBool("AutoCheckUpdates", true); } set { SetBool("AutoCheckUpdates", value); } }
        public static string LastUpdateCheck { get { return Get("LastUpdateCheck", "") as string ?? ""; } set { Set("LastUpdateCheck", value ?? ""); } }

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
