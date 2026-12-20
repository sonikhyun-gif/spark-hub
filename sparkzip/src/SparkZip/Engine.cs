using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;

namespace SparkZip
{
    public enum CompressFormat { Zip, SevenZip, Tar, TarGz, TarBz2, TarXz }

    public enum OverwriteMode { Rename = 0, Overwrite = 1, Skip = 2 }

    public sealed class CompressOptions
    {
        public CompressFormat Format = CompressFormat.Zip;
        public int Level = 5;              // 0 = store, 1 fastest ... 9 ultra
        public string Password;            // null/empty = no encryption
        public bool EncryptNames = true;   // 7z only
        public string VolumeSize;          // e.g. "100m"; null = no split
        public string OutputPath;

        public static string Extension(CompressFormat f)
        {
            switch (f)
            {
                case CompressFormat.SevenZip: return ".7z";
                case CompressFormat.Tar: return ".tar";
                case CompressFormat.TarGz: return ".tar.gz";
                case CompressFormat.TarBz2: return ".tar.bz2";
                case CompressFormat.TarXz: return ".tar.xz";
                default: return ".zip";
            }
        }

        public static bool SupportsPassword(CompressFormat f) { return f == CompressFormat.Zip || f == CompressFormat.SevenZip; }

        /// <summary>The 7-Zip ZIP encoder only accepts ASCII passwords (7Z accepts any).</summary>
        public static bool PasswordOk(CompressFormat f, string pw)
        {
            if (string.IsNullOrEmpty(pw) || f != CompressFormat.Zip) return true;
            foreach (char c in pw) if (c < 0x20 || c > 0x7E) return false;
            return true;
        }

        public const string ZipPasswordRule = "ZIP 암호에는 영문, 숫자, 기호만 쓸 수 있습니다.\n한글 암호를 쓰려면 7Z 형식을 고르세요.";
    }

    public static class ArchiveNames
    {
        // Formats the bundled 7-Zip engine can open.
        public static readonly string[] ExtractExtensions =
        {
            "7z", "zip", "zipx", "rar", "tar", "gz", "tgz", "bz2", "tbz", "tbz2", "xz", "txz", "lzma", "tlz",
            "zst", "tzst", "z", "taz", "iso", "img", "cab", "arj", "lzh", "lha", "cpio", "rpm", "deb",
            "wim", "xar", "dmg", "vhd", "vhdx", "001"
        };

        static readonly string[] CompoundSuffixes =
        {
            ".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar.lzma", ".tar.lz", ".tar.z",
            ".tgz", ".tbz", ".tbz2", ".txz", ".tzst", ".tlz", ".taz"
        };

        public static bool IsArchive(string path)
        {
            string ext = Path.GetExtension(path).TrimStart('.').ToLowerInvariant();
            return ExtractExtensions.Contains(ext) || System.Text.RegularExpressions.Regex.IsMatch(ext, @"^\d{3}$")
                || System.Text.RegularExpressions.Regex.IsMatch(ext, @"^r\d{2}$");
        }

        /// <summary>.tar.gz and friends: two layers, extracted in one pass through a pipe.</summary>
        public static bool IsCompoundTar(string path)
        {
            string lower = path.ToLowerInvariant();
            return CompoundSuffixes.Any(s => lower.EndsWith(s, StringComparison.Ordinal));
        }

        /// <summary>"photos.tar.gz" -> "photos", "movie.part1.rar" -> "movie", "data.7z.001" -> "data".</summary>
        public static string BaseName(string path)
        {
            string name = Path.GetFileName(path);
            string lower = name.ToLowerInvariant();
            foreach (var s in CompoundSuffixes)
                if (lower.EndsWith(s, StringComparison.Ordinal)) return Clean(name.Substring(0, name.Length - s.Length), name);
            var m = System.Text.RegularExpressions.Regex.Match(name, @"^(.*)\.part0*\d+\.rar$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (m.Success) return Clean(m.Groups[1].Value, name);
            m = System.Text.RegularExpressions.Regex.Match(name, @"^(.*)\.(7z|zip|rar|tar)\.\d{3}$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (m.Success) return Clean(m.Groups[1].Value, name);
            return Clean(Path.GetFileNameWithoutExtension(name), name);
        }

        static string Clean(string b, string fallback)
        {
            b = b.Trim().TrimEnd('.');
            return b.Length == 0 ? fallback + "_files" : b;
        }

        public static string UniqueDir(string parent, string name)
        {
            string p = Path.Combine(parent, name);
            for (int i = 2; Directory.Exists(p) || File.Exists(p); i++) p = Path.Combine(parent, name + " (" + i + ")");
            return p;
        }

        public static string UniqueFile(string path)
        {
            if (!File.Exists(path) && !Directory.Exists(path)) return path;
            string dir = Path.GetDirectoryName(path);
            string file = Path.GetFileName(path);
            string ext = "";
            string lower = file.ToLowerInvariant();
            foreach (var s in new[] { ".tar.gz", ".tar.bz2", ".tar.xz" })
                if (lower.EndsWith(s, StringComparison.Ordinal)) { ext = file.Substring(file.Length - s.Length); break; }
            if (ext.Length == 0) ext = Path.GetExtension(file);
            string stem = file.Substring(0, file.Length - ext.Length);
            for (int i = 2; ; i++)
            {
                string c = Path.Combine(dir, stem + " (" + i + ")" + ext);
                if (!File.Exists(c) && !Directory.Exists(c)) return c;
            }
        }

        /// <summary>Default archive path for a set of inputs: "a.txt" -> "a.zip", many files -> "&lt;parent folder&gt;.zip".</summary>
        public static string DefaultArchivePath(IList<string> inputs, CompressFormat f)
        {
            string first = inputs[0].TrimEnd('\\');
            string parent = Path.GetDirectoryName(first) ?? first;
            string stem;
            if (inputs.Count == 1)
                stem = Directory.Exists(first) ? Path.GetFileName(first) : Path.GetFileNameWithoutExtension(first);
            else
                stem = Path.GetFileName(parent.TrimEnd('\\'));
            if (string.IsNullOrEmpty(stem)) stem = "압축파일";
            return Path.Combine(parent, stem + CompressOptions.Extension(f));
        }
    }

    /// <summary>The actual compress / extract operations (no UI).</summary>
    public static class Engine
    {
        static string Pw(string password) { return "-p" + (string.IsNullOrEmpty(password) ? SevenZip.NoPassword : password); }

        static string OverwriteSwitch(OverwriteMode m)
        {
            switch (m)
            {
                case OverwriteMode.Overwrite: return "-aoa";
                case OverwriteMode.Skip: return "-aos";
                default: return "-aou";
            }
        }

        /// <summary>Extracts (all or some) entries straight into destDir.</summary>
        public static RunResult ExtractInto(string archive, string destDir, string password, OverwriteMode mode,
            IList<string> onlyPaths, Action<int, string> progress, CancellationToken ct)
        {
            Directory.CreateDirectory(destDir);
            if (ArchiveNames.IsCompoundTar(archive))
            {
                var producer = new List<string> { "x", "-so", "--", archive };
                var consumer = new List<string> { "x", "-si", "-ttar", OverwriteSwitch(mode), "-o" + destDir };
                if (onlyPaths != null && onlyPaths.Count > 0) { consumer.Add("--"); consumer.AddRange(onlyPaths); }
                return SevenZip.RunPiped(producer, Path.GetDirectoryName(archive), consumer, destDir, progress, ct);
            }
            var args = new List<string> { "x", "-o" + destDir, OverwriteSwitch(mode), Pw(password), "--", archive };
            if (onlyPaths != null) args.AddRange(onlyPaths);
            return SevenZip.Run(args, Path.GetDirectoryName(archive), progress, ct);
        }

        public enum Placement { Smart, OwnFolder }

        /// <summary>
        /// Extracts next to the archive. Smart: a single top-level item lands right here, otherwise a
        /// folder named after the archive is made. OwnFolder: always a folder named after the archive,
        /// without nesting "name\name\" when the archive already holds one folder of that name.
        /// Returns the path that was created (file or folder) in <paramref name="created"/>.
        /// </summary>
        public static RunResult ExtractBeside(string archive, string targetParent, Placement placement, string password,
            Action<int, string> progress, CancellationToken ct, out string created)
        {
            created = null;
            string parent = targetParent ?? Path.GetDirectoryName(Path.GetFullPath(archive));
            string baseName = ArchiveNames.BaseName(archive);
            string staging = Path.Combine(parent, ".sparkzip-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(staging);
            try { new DirectoryInfo(staging).Attributes |= FileAttributes.Hidden; } catch { }
            RunResult r;
            try
            {
                r = ExtractInto(archive, staging, password, OverwriteMode.Rename, null, progress, ct);
                if (!r.Ok) { TryDelete(staging); return r; }
                var items = new DirectoryInfo(staging).GetFileSystemInfos();
                if (items.Length == 0) { TryDelete(staging); return r; }
                bool single = items.Length == 1;
                bool singleDirSameName = single && (items[0].Attributes & FileAttributes.Directory) != 0
                    && string.Equals(items[0].Name, baseName, StringComparison.OrdinalIgnoreCase);
                if (single && (placement == Placement.Smart || singleDirSameName))
                {
                    var it = items[0];
                    string dst = (it.Attributes & FileAttributes.Directory) != 0
                        ? ArchiveNames.UniqueDir(parent, it.Name)
                        : ArchiveNames.UniqueFile(Path.Combine(parent, it.Name));
                    if ((it.Attributes & FileAttributes.Directory) != 0) Directory.Move(it.FullName, dst);
                    else File.Move(it.FullName, dst);
                    TryDelete(staging);
                    created = dst;
                }
                else
                {
                    string dst = ArchiveNames.UniqueDir(parent, baseName);
                    try { new DirectoryInfo(staging).Attributes &= ~FileAttributes.Hidden; } catch { }
                    Directory.Move(staging, dst);
                    created = dst;
                }
                return r;
            }
            catch
            {
                TryDelete(staging);
                throw;
            }
        }

        public static void TryDelete(string path)
        {
            try
            {
                if (Directory.Exists(path))
                {
                    foreach (var f in Directory.GetFiles(path, "*", SearchOption.AllDirectories))
                        try { File.SetAttributes(f, FileAttributes.Normal); } catch { }
                    Directory.Delete(path, true);
                }
                else if (File.Exists(path)) File.Delete(path);
            }
            catch { }
        }

        static string CommonParent(IList<string> inputs, out List<string> names)
        {
            names = new List<string>();
            string parent = null;
            foreach (var raw in inputs)
            {
                string full = Path.GetFullPath(raw.TrimEnd('\\'));
                string p = Path.GetDirectoryName(full);
                if (parent == null) parent = p;
                else if (!string.Equals(parent, p, StringComparison.OrdinalIgnoreCase)) parent = "";
            }
            if (!string.IsNullOrEmpty(parent))
            {
                foreach (var raw in inputs) names.Add(Path.GetFileName(Path.GetFullPath(raw.TrimEnd('\\'))));
                return parent;
            }
            foreach (var raw in inputs) names.Add(Path.GetFullPath(raw.TrimEnd('\\')));
            return null;
        }

        public static RunResult Compress(IList<string> inputs, CompressOptions o, Action<int, string> progress, CancellationToken ct)
        {
            List<string> names;
            string workDir = CommonParent(inputs, out names);
            if (!CompressOptions.PasswordOk(o.Format, o.Password))
                return new RunResult { ExitCode = 7, Error = CompressOptions.ZipPasswordRule };
            string outPath = Path.GetFullPath(o.OutputPath);
            Directory.CreateDirectory(Path.GetDirectoryName(outPath));
            RunResult r;
            int level = Math.Max(0, Math.Min(9, o.Level));
            if (o.Format == CompressFormat.TarGz || o.Format == CompressFormat.TarBz2 || o.Format == CompressFormat.TarXz)
            {
                string t = o.Format == CompressFormat.TarGz ? "gzip" : o.Format == CompressFormat.TarBz2 ? "bzip2" : "xz";
                var producer = new List<string> { "a", "-ttar", "-so", "-an", "--" };
                producer.AddRange(names);
                string inner = Path.GetFileName(outPath);
                int dot = inner.LastIndexOf('.');
                if (dot > 0) inner = inner.Substring(0, dot);
                if (!inner.EndsWith(".tar", StringComparison.OrdinalIgnoreCase)) inner += ".tar";
                var consumer = new List<string> { "a", "-t" + t, "-mx" + Math.Max(1, level), "-si" + inner, "--", outPath };
                r = SevenZip.RunPiped(producer, workDir, consumer, Path.GetDirectoryName(outPath), progress, ct);
            }
            else
            {
                var args = new List<string> { "a" };
                switch (o.Format)
                {
                    case CompressFormat.SevenZip: args.Add("-t7z"); args.Add("-mx" + level); break;
                    case CompressFormat.Tar: args.Add("-ttar"); break;
                    default: args.Add("-tzip"); args.Add("-mx" + level); args.Add("-mcu=on"); break;
                }
                if (!string.IsNullOrEmpty(o.Password) && CompressOptions.SupportsPassword(o.Format))
                {
                    args.Add("-p" + o.Password);
                    if (o.Format == CompressFormat.SevenZip && o.EncryptNames) args.Add("-mhe=on");
                    if (o.Format == CompressFormat.Zip) args.Add("-mem=AES256");
                }
                if (!string.IsNullOrEmpty(o.VolumeSize)) args.Add("-v" + o.VolumeSize);
                args.Add("-ssw"); // also compress files that are open in other programs
                args.Add("--");
                args.Add(outPath);
                args.AddRange(names);
                r = SevenZip.Run(args, workDir, progress, ct);
            }
            if (!r.Ok)
            {
                TryDelete(outPath);
                if (!string.IsNullOrEmpty(o.VolumeSize))
                    foreach (var f in Directory.GetFiles(Path.GetDirectoryName(outPath), Path.GetFileName(outPath) + ".*"))
                        TryDelete(f);
            }
            return r;
        }
    }
}
