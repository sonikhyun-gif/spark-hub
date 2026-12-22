using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;

namespace SparkZip
{
    /// <summary>
    /// This PC's identity for the common error intake (contract v3, per-PC certificates).
    ///
    /// - The PC makes its own EC P-256 key pair once. The private key lives in the Windows key store
    ///   (CNG, current user) and is created non-exportable, so it never leaves this PC.
    /// - It enrols at https://update.sonic.pe.kr/api/fix/enroll with a certificate request (CSR); the
    ///   server approves automatically and returns a 1-year client certificate signed by the spark-fix CA.
    /// - Each report to fix.sonic.pe.kr carries that certificate and an ECDSA signature over
    ///   app \n time \n nonce \n hex(SHA256(body)).
    /// - The app only holds the CA's public certificate, injected at build time (FixCaCert). Without it
    ///   nothing is enrolled or sent; reports stay on disk.
    /// </summary>
    public sealed class FixClient
    {
        public const string EnrollUrl = "https://update.sonic.pe.kr/api/fix/enroll";
        const int RenewDays = 30;

        public readonly string App;
        public readonly string StateDir;
        public readonly string KeyName;
        readonly X509Certificate2 _ca;

        public FixClient(string app, string stateDir, string keyName, X509Certificate2 ca)
        {
            App = app; StateDir = stateDir; KeyName = keyName; _ca = ca;
        }

        /// <summary>The client this app uses; null when the build has no CA certificate.</summary>
        public static FixClient ForApp()
        {
            var ca = BuildCa();
            if (ca == null) return null;
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SparkZip", "fix");
            return new FixClient(Reporter.AppId, dir, "SparkZip.Fix.Device", ca);
        }

        /// <summary>spark-fix CA certificate (public), injected at build time: -p:FixCaCert=&lt;base64 DER&gt;.</summary>
        public static X509Certificate2 BuildCa()
        {
            foreach (var a in typeof(FixClient).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyMetadataAttribute), false))
            {
                var m = (System.Reflection.AssemblyMetadataAttribute)a;
                if (m.Key != "FixCaCert" || string.IsNullOrWhiteSpace(m.Value)) continue;
                try { return new X509Certificate2(Convert.FromBase64String(m.Value.Trim())); } catch { return null; }
            }
            return null;
        }

        string DeviceFile { get { return Path.Combine(StateDir, "device.txt"); } }
        string CertFile { get { return Path.Combine(StateDir, "cert.der"); } }

        public string DeviceId
        {
            get
            {
                try
                {
                    if (File.Exists(DeviceFile))
                    {
                        Guid g;
                        if (Guid.TryParse(File.ReadAllText(DeviceFile).Trim(), out g)) return g.ToString();
                    }
                    Directory.CreateDirectory(StateDir);
                    string id = Guid.NewGuid().ToString();
                    File.WriteAllText(DeviceFile, id);
                    return id;
                }
                catch { return null; }
            }
        }

        /// <summary>Opens this PC's key, creating it (non-exportable) the first time.</summary>
        public ECDsaCng OpenKey()
        {
            CngKey key;
            if (CngKey.Exists(KeyName)) key = CngKey.Open(KeyName);
            else
            {
                key = CngKey.Create(CngAlgorithm.ECDsaP256, KeyName, new CngKeyCreationParameters
                {
                    ExportPolicy = CngExportPolicies.None,
                    KeyCreationOptions = CngKeyCreationOptions.None,
                    Provider = CngProvider.MicrosoftSoftwareKeyStorageProvider,
                });
            }
            return new ECDsaCng(key);
        }

        /// <summary>Removes the key and certificate (used by tests and when the identity is reset).</summary>
        public void Reset()
        {
            try { if (CngKey.Exists(KeyName)) using (var k = CngKey.Open(KeyName)) k.Delete(); } catch { }
            try { if (Directory.Exists(StateDir)) Directory.Delete(StateDir, true); } catch { }
        }

        public static string Pem(string label, byte[] der)
        {
            var b = Convert.ToBase64String(der);
            var sb = new StringBuilder("-----BEGIN " + label + "-----\n");
            for (int i = 0; i < b.Length; i += 64) sb.Append(b, i, Math.Min(64, b.Length - i)).Append('\n');
            return sb.Append("-----END " + label + "-----\n").ToString();
        }

        static byte[] FromPem(string pem)
        {
            var m = Regex.Match(pem ?? "", "-----BEGIN CERTIFICATE-----(.*?)-----END CERTIFICATE-----", RegexOptions.Singleline);
            return m.Success ? Convert.FromBase64String(Regex.Replace(m.Groups[1].Value, @"\s", "")) : null;
        }

        public string MakeCsrPem(ECDsa key, string deviceId)
        {
            var req = new CertificateRequest("CN=" + deviceId + ", O=" + App, key, HashAlgorithmName.SHA256);
            return Pem("CERTIFICATE REQUEST", req.CreateSigningRequest());
        }

        /// <summary>The stored certificate if it is still good for more than <see cref="RenewDays"/> days.</summary>
        public X509Certificate2 CurrentCert(ECDsa key)
        {
            try
            {
                if (!File.Exists(CertFile)) return null;
                var c = new X509Certificate2(File.ReadAllBytes(CertFile));
                if (!Valid(c, key)) return null;
                return c.NotAfter.ToUniversalTime() > DateTime.UtcNow.AddDays(RenewDays) ? c : null;
            }
            catch { return null; }
        }

        /// <summary>Issued by our CA, for this key, for this app, inside its validity period.</summary>
        public bool Valid(X509Certificate2 c, ECDsa key)
        {
            try
            {
                var now = DateTime.UtcNow;
                if (now < c.NotBefore.ToUniversalTime() || now > c.NotAfter.ToUniversalTime()) return false;
                if (!c.Subject.Contains("O=" + App)) return false;
                using (var pub = c.GetECDsaPublicKey())
                {
                    if (pub == null) return false;
                    var a = pub.ExportParameters(false).Q; var b = key.ExportParameters(false).Q;
                    if (!a.X.SequenceEqual(b.X) || !a.Y.SequenceEqual(b.Y)) return false;
                }
                using (var chain = new X509Chain())
                {
                    chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
                    chain.ChainPolicy.VerificationFlags = X509VerificationFlags.AllowUnknownCertificateAuthority;
                    chain.ChainPolicy.ExtraStore.Add(_ca);
                    chain.Build(c);
                    // The chain must end at exactly our CA (signature checked by Windows); nothing else may be wrong.
                    if (chain.ChainElements.Count != 2 || chain.ChainElements[1].Certificate.Thumbprint != _ca.Thumbprint) return false;
                    foreach (X509ChainStatus s in chain.ChainStatus)
                        if (s.Status != X509ChainStatusFlags.NoError && s.Status != X509ChainStatusFlags.UntrustedRoot) return false;
                }
                return true;
            }
            catch { return false; }
        }

        /// <summary>
        /// Returns a usable certificate, enrolling or renewing first when needed. Null when enrolment failed
        /// (server down, refused); the caller keeps its reports.
        /// </summary>
        public X509Certificate2 EnsureCert(ECDsa key, string enrollUrl, int timeoutMs, out string error)
        {
            error = null;
            var cur = CurrentCert(key);
            if (cur != null) return cur;
            string deviceId = DeviceId;
            if (deviceId == null) { error = "no device id"; return null; }
            string body = "{"
                + "\"app\":" + Reporter.Json(App)
                + ",\"csr\":" + Reporter.Json(MakeCsrPem(key, deviceId))
                + ",\"machine\":" + Reporter.Json(Environment.MachineName)
                + ",\"version\":" + Reporter.Json(Updater.CurrentText)
                + "}";
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(enrollUrl);
                req.Method = "POST";
                req.ContentType = "application/json; charset=utf-8";
                req.Timeout = timeoutMs; req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "SparkZip/" + Updater.CurrentText;
                var bytes = Encoding.UTF8.GetBytes(body);
                req.ContentLength = bytes.Length;
                using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                string text;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) text = r.ReadToEnd();
                var m = Regex.Match(text, "\"cert\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                var der = m.Success ? FromPem(Regex.Unescape(m.Groups[1].Value)) : null;
                if (der == null) { error = "no certificate in answer"; return null; }
                var c = new X509Certificate2(der);
                if (!Valid(c, key)) { error = "certificate not from our CA or not for this key"; return null; }
                Directory.CreateDirectory(StateDir);
                File.WriteAllBytes(CertFile, der);
                return c;
            }
            catch (WebException ex)
            {
                var resp = ex.Response as HttpWebResponse;
                error = resp != null ? "enroll HTTP " + (int)resp.StatusCode : ex.Status.ToString();
                return null;
            }
            catch (Exception ex) { error = ex.Message; return null; }
        }

        public static string Hex(byte[] b) { return string.Concat(b.Select(x => x.ToString("x2"))); }

        /// <summary>The bytes that are signed: UTF-8 of app \n time \n nonce \n hex(SHA256(body)).</summary>
        public static byte[] SignedBytes(string app, string time, string nonce, byte[] body)
        {
            string bodyHash;
            using (var sha = SHA256.Create()) bodyHash = Hex(sha.ComputeHash(body));
            return Encoding.UTF8.GetBytes(app + "\n" + time + "\n" + nonce + "\n" + bodyHash);
        }

        /// <summary>Adds X-Fix-App/Time/Nonce/Cert/Signature. Signature = base64 ECDSA P-256 SHA-256, r||s (64 bytes).</summary>
        public void SignRequest(HttpWebRequest req, ECDsa key, X509Certificate2 cert, byte[] body)
        {
            string time = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
            var nb = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(nb);
            string nonce = Hex(nb);
            req.Headers["X-Fix-App"] = App;
            req.Headers["X-Fix-Time"] = time;
            req.Headers["X-Fix-Nonce"] = nonce;
            req.Headers["X-Fix-Cert"] = Convert.ToBase64String(cert.RawData);
            req.Headers["X-Fix-Signature"] = Convert.ToBase64String(key.SignData(SignedBytes(App, time, nonce, body), HashAlgorithmName.SHA256));
        }
    }
}
