using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace SparkZip
{
    /// <summary>
    /// Keeps names and contents out of error reports. File names, paths, mail addresses, phone numbers and
    /// the Windows user name never leave this PC. Two layers:
    /// - <see cref="EngineText"/>: 7-Zip output mixes messages with file names, so only known messages are kept.
    /// - <see cref="Clean"/>: runs over every report just before it is stored, whatever wrote the text.
    /// When unsure it removes too much rather than too little.
    /// </summary>
    public static class Privacy
    {
        const RegexOptions I = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

        /// <summary>Messages of 7-Zip, Windows and SparkZip that carry no names.</summary>
        static readonly string[] Known =
        {
            "Can not open encrypted archive", "Cannot open encrypted archive", "Can not open the file as archive", "Cannot open the file as archive",
            "Can not open the file as", "Cannot open the file as",
            "Can not open output file", "Cannot open output file", "Can not open input file", "Cannot open input file",
            "Can not create symbolic link", "Cannot create symbolic link", "Can not create hard link", "Cannot create hard link",
            "Can not create folder", "Cannot create folder", "Can not delete output file", "Cannot delete output file",
            "Can not rename existing file", "Cannot rename existing file", "Can not set length for output file", "Cannot set length for output file",
            "Can not find archive file", "Cannot find archive file", "Can not use absolute pathnames for this command",
            "Dangerous link path was ignored", "Dangerous symbolic link path was ignored", "Duplicate filename on disk", "Duplicate archive path", "Duplicate filename in archive",
            "There is not enough space on the disk", "There is not enough space",
            "The system cannot find the file specified", "The system cannot find the path specified", "No more files",
            "The process cannot access the file because it is being used by another process",
            "The filename, directory name, or volume label syntax is incorrect", "Access is denied", "The parameter is incorrect",
            "Unexpected end of archive", "Unexpected end of data", "There are data after the end of archive", "There are some data after the end of the payload data",
            "Unconfirmed start of archive", "Unavailable start of archive", "Missing volume", "Is not archive", "Headers Error", "Header Error",
            "CRC Failed", "Data Error", "Wrong password", "Unsupported Method", "Unsupported feature", "Unsupported command", "Unavailable data",
            "Incorrect command line", "Incorrect item in listfile", "Can not allocate required memory", "Cannot allocate required memory", "Memory allocation error",
            "not implemented", "The archive is read only", "E_FAIL", "E_INVALIDARG", "E_NOTIMPL",
            "Archives with Errors", "Archives with Warnings", "Open Errors", "Sub items Errors", "Scan WARNINGS", "System ERROR", "Break signaled",
            "액세스가 거부되었습니다", "지정된 경로를 찾을 수 없습니다", "지정된 파일을 찾을 수 없습니다", "디스크 공간이 부족합니다", "디스크에 공간이 부족합니다",
            "다른 프로세스가 파일을 사용 중이기 때문에", "파일 이름, 디렉터리 이름 또는 볼륨 레이블 구문이 잘못되었습니다", "매개 변수가 틀립니다",
            "압축 파일로 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다", "압축 파일을 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다",
            "분할 압축 파일의 일부가 없거나 파일이 잘렸습니다", "압축 파일이 손상되었습니다", "파일을 찾을 수 없습니다",
        };

        /// <summary>Known messages found in 7-Zip output, each once with a count. Everything else (names) is dropped.</summary>
        public static string EngineText(string s)
        {
            var order = new List<string>();
            var count = new Dictionary<string, int>();
            int dropped = 0;
            foreach (var line in (s ?? "").Replace("\r", "\n").Split('\n'))
            {
                if (line.Trim().Length == 0) continue;
                string rest = line;
                var hits = new List<string>();
                foreach (var k in Known)
                {
                    int at = rest.IndexOf(k, StringComparison.OrdinalIgnoreCase);
                    if (at < 0) continue;
                    hits.Add(k);
                    rest = rest.Remove(at, k.Length); // so a shorter message inside this one is not counted again
                }
                if (hits.Count == 0) { dropped++; continue; }
                string key = string.Join(" : ", hits);
                if (!count.ContainsKey(key)) { count[key] = 0; order.Add(key); }
                count[key]++;
            }
            var sb = new StringBuilder();
            foreach (var k in order) sb.Append(k).Append(count[k] > 1 ? " (" + count[k] + "번)" : "").Append('\n');
            if (dropped > 0) sb.Append("(이름이 들어 있을 수 있는 줄 ").Append(dropped).Append("개는 뺐습니다)\n");
            return sb.ToString().TrimEnd('\n');
        }

        /// <summary>".zip" for a known archive type, "" for anything else (an unknown ending could be part of a name).</summary>
        public static string Ext(string path)
        {
            var m = Regex.Match(path ?? "", @"\.([A-Za-z0-9]{1,4})$");
            return m.Success && ArchiveExts.Contains(m.Groups[1].Value.ToLowerInvariant()) ? "." + m.Groups[1].Value.ToLowerInvariant() : "";
        }

        static readonly HashSet<string> ArchiveExts = new HashSet<string>(("7z zip zipx rar tar gz tgz bz2 tbz tbz2 xz txz lzma tlz zst tzst z taz iso img cab arj lzh lha cpio rpm deb " +
            "wim xar dmg vhd vhdx 001 alz egg").Split(' '));

        /// <summary>A 7-Zip command line with switches only: names, folders and passwords replaced.</summary>
        public static string Command(IEnumerable<string> args)
        {
            var sb = new StringBuilder();
            bool names = false, first = true;
            foreach (var a in args)
            {
                if (sb.Length > 0) sb.Append(' ');
                if (first) { sb.Append(a); first = false; continue; }
                if (!names && a == "--") { names = true; sb.Append(a); continue; }
                if (!names && a.StartsWith("-", StringComparison.Ordinal))
                {
                    var m = Regex.Match(a, @"^-(p|o|w|i|x|si(?!$)|so(?!$))(.+)$");
                    if (m.Success) sb.Append('-').Append(m.Groups[1].Value).Append(m.Groups[1].Value == "p" ? "***" : "<가림>");
                    else sb.Append(a);
                }
                else sb.Append("<이름>").Append(Ext(a));
            }
            return sb.ToString();
        }

        const string FileExts = "7z|zipx?|rar|tar|t?gz|t?bz2?|t?xz|lzma|t?zst|iso|img|cab|arj|lz[ha]|cpio|rpm|deb|wim|dmg|vhdx?|alz|egg|" +
            "docx?|docm|xlsx?|xlsm|csv|pptx?|pdf|hwpx?|hwt|cell|show|nxl|txt|bak|tmp|ini|cfg|dat|bin|dwg|dxf|skp|ya?ml|rtf|md|log|json|xml|html?|jpe?g|png|gif|bmp|webp|heic|tiff?|psd|ai|svg|" +
            "mp[34]|m4[av]|wav|flac|ogg|avi|mkv|mov|wmv|exe|msi|dll|bat|cmd|ps1|lnk|py|js|cs|java|cpp|sql|db|eml|msg|pst|ics|vcf|apk|key|pem|pfx|p12";

        const string PathEnd = @"(?:[^\r\n]*\.(?:" + FileExts + @")(?![A-Za-z0-9_.])|[^\r\n]*)";

        /// <summary>A quoted full path, up to the last quote on the line: folder names may hold an apostrophe themselves.</summary>
        static readonly Regex QuotedPath = new Regex(@"['""“‘](?:[A-Za-z]:[\\/]|\\\\)[^\r\n]*['""”’]", I);

        static readonly KeyValuePair<Regex, string>[] Rules =
        {
            R(@"\b(?:https?|ftp|file|content)://[^\s""'<>]+", "<주소>"),
            R(@"[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+", "<메일>"),
            // Drive, network and unix-style paths: up to the last known file ending on the line, or else to the end of the line
            // (a dot inside a folder name must not end the match early).
            R(@"(?<![A-Za-z])[A-Za-z]:[\\/]" + PathEnd, "<경로>"),
            R(@"\\\\[^\\\s]" + PathEnd, "<경로>"),
            R(@"(?<![\w/])/(?:Users|home|mnt|media|Volumes|storage)/" + PathEnd, "<경로>"),
            // Relative paths and bare file names.
            R(@"[^\s""'<>|:*?\\]+(?:\\[^\s""'<>|:*?\\]+)+", "<경로>"),
            R(@"(?<![\w.])(?!(?:7z\.exe|7z\.dll|SparkZip\.exe)\b)[^\s""'<>|:*?\\/()]+\.(?:" + FileExts + @")(?![A-Za-z0-9_.])", "<파일>"),
            R(@"(?<!\d)\d{6}-?[1-8]\d{6}(?!\d)", "<번호>"),
            R(@"(?<!\d)(?:\+82[\-. ]?)?0?1[016789][\-. ]?\d{3,4}[\-. ]?\d{4}(?!\d)", "<번호>"),
            R(@"(?<!\d)0\d{1,2}[\-. ]\d{3,4}[\-. ]\d{4}(?!\d)", "<번호>"),
        };

        static KeyValuePair<Regex, string> R(string rx, string to) { return new KeyValuePair<Regex, string>(new Regex(rx, I), to); }

        static readonly Regex Quoted = new Regex("(['\"“‘])([^'\"“”‘’\\r\\n]*)(['\"”’])");

        public static string Clean(string s) { return Clean(s, Environment.UserName); }

        public static string Clean(string s, string userName)
        {
            if (string.IsNullOrEmpty(s)) return s ?? "";
            s = OpLog.Mask(s);
            // 'name' in Windows and .NET messages: keep type names, drop anything that looks like a file or path.
            s = QuotedPath.Replace(s, "'<경로>'");
            s = Quoted.Replace(s, m =>
            {
                string v = m.Groups[2].Value;
                if (Regex.IsMatch(v, @"^(?:System|Microsoft|SparkZip)\.[\w.`\[\],]+$")) return m.Value;
                return v.IndexOf('\\') >= 0 || v.IndexOf('/') >= 0 || Regex.IsMatch(v, @"\.\w{1,8}$") ? m.Groups[1].Value + "<가림>" + m.Groups[3].Value : m.Value;
            });
            foreach (var r in Rules) s = r.Key.Replace(s, r.Value);
            if (!string.IsNullOrEmpty(userName) && userName.Length >= 2)
                s = Regex.Replace(s, @"(?<![\w\-])" + Regex.Escape(userName) + @"(?![A-Za-z0-9_\-])", "<사용자>", I);
            return s;
        }
    }

    /// <summary>The last few things done in this window, by name only ("풀기", "압축 파일 열기"). In memory, never on disk.</summary>
    public static class Recent
    {
        const int Max = 30;
        static readonly Queue<string> Items = new Queue<string>();

        /// <summary>Last failure as "operation: kind of error", for a report opened after the error window was closed.</summary>
        public static string LastFailure = "";

        public static void Add(string action)
        {
            lock (Items)
            {
                Items.Enqueue(DateTime.Now.ToString("HH:mm:ss") + "  " + action);
                while (Items.Count > Max) Items.Dequeue();
            }
        }

        public static string Text { get { lock (Items) return string.Join("\n", Items.ToArray()); } }
    }
}
