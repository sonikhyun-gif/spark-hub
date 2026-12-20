using System.IO;

namespace SparkZip
{
    /// <summary>Files embedded in SparkZip.exe (7-Zip engine, license, readme).</summary>
    public static class Embedded
    {
        public static readonly string[] Names = { "7z.exe", "7z.dll", "License-7zip.txt", "README.txt" };

        public static bool Has(string name)
        {
            using (var s = typeof(Embedded).Assembly.GetManifestResourceStream("engine." + name)) return s != null;
        }

        /// <summary>Writes one embedded file. Returns false if it isn't embedded.</summary>
        public static bool Write(string name, string path)
        {
            using (var s = typeof(Embedded).Assembly.GetManifestResourceStream("engine." + name))
            {
                if (s == null) return false;
                string tmp = path + ".new";
                using (var f = File.Create(tmp)) s.CopyTo(f);
                if (File.Exists(path)) File.Delete(path);
                File.Move(tmp, path);
                return true;
            }
        }

        /// <summary>Puts 7z.exe and 7z.dll into dir (skips files already there unless overwrite).</summary>
        public static bool WriteEngine(string dir, bool overwrite)
        {
            if (!Has("7z.exe") || !Has("7z.dll")) return false;
            Directory.CreateDirectory(dir);
            foreach (var n in new[] { "7z.exe", "7z.dll" })
            {
                string p = Path.Combine(dir, n);
                if (overwrite || !File.Exists(p)) Write(n, p);
            }
            return true;
        }
    }
}
