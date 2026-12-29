using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace SparkZip
{
    // The rest of the app, reduced to what the report code asks for.
    public static class Settings { public static bool SendErrorReports = true; public static string StateText = "시험"; }
    public static class Updater { public const string CurrentText = "1.4.0"; }

    /// <summary>Linux has no Windows key store, so only the key itself is kept in a file.</summary>
    class FileKeyClient : FixClient
    {
        readonly string _file;
        public FileKeyClient(string state, string file, X509Certificate2 ca) : base(Reporter.AppId, state, "x", ca) { _file = file; }
        public override ECDsa OpenKey()
        {
            var k = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            if (File.Exists(_file)) k.ImportPkcs8PrivateKey(File.ReadAllBytes(_file), out _);
            else File.WriteAllBytes(_file, k.ExportPkcs8PrivateKey());
            return k;
        }
        protected override void DeleteKey() { File.Delete(_file); }
    }

    static class E2E
    {
        static int _fails;
        static void Ok(bool b, string what) { if (!b) _fails++; Console.WriteLine((b ? "PASS  " : "FAIL  ") + what); }
        static int Left { get { return Reporter.PendingCount; } }

        static int Main(string[] a)
        {
            string srv = a[0], enroll = a[0] + "/api/fix/enroll", dir = a[1];
            var ca = FixClient.BuildCa();
            Ok(ca != null, "CA certificate is in the build");
            var c = new FileKeyClient(Path.Combine(dir, "device"), Path.Combine(dir, "k1"), ca);
            Recent.Add("압축 파일 열기");

            var r = Reporter.SendUserReport("큰 파일을 풀면 멈춰요\nC:\\Users\\kim\\급여대장.zip", "압축 풀기 오류 창", srv, c, enroll);
            Ok(r == Reporter.UserResult.Sent && Left == 0, "user report: enrolled, signed, accepted (" + r + " " + c.LastError + ")");
            var bad = OpLog.Start("x-smart", "/home/kim/급여대장.zip");
            bad.Write("7z " + Privacy.Command(new[] { "x", "-pSECRET", "--", "급여대장.zip" }));
            bad.Fail("압축 파일이 손상되었습니다", Privacy.EngineText("ERROR: CRC Failed : 급여대장.xlsx"));
            Ok(Left == 1 && Reporter.SendPending(srv, c, enroll) == 1 && Left == 0, "automatic report accepted");
            r = Reporter.SendUserReport("서버 꺼짐 시험", null, "http://127.0.0.1:1", c, "http://127.0.0.1:1/x", 2000);
            Ok(r == Reporter.UserResult.Kept && Left == 1, "server unreachable: kept (" + r + ")");
            Settings.SendErrorReports = false;
            Reporter.Tidy();
            Ok(Reporter.SendPending(srv, c, enroll) == 1 && Left == 0, "kept user report goes out next time, even with automatic reports off");
            Settings.SendErrorReports = true;
            Reporter.Save(new string('x', 200), "operation", "x-smart", "too long id", "", "");
            Reporter.SendPending(srv, c, enroll);
            Ok(Left == 0, "a report the server refuses (400) is dropped");
            Console.WriteLine(_fails == 0 ? "E2E: all passed" : "E2E: " + _fails + " failed");
            return _fails;
        }
    }
}
